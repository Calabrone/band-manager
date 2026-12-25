<?php
declare(strict_types=1);

/**
 * Test della migrazione v12 (contenuti dei brani: studio_take con song_id, conversione di song_audio).
 * Lavora su una copia dei sorgenti in una cartella temporanea, con DB e file propri: non tocca il sito.
 * Uso (container di deploy/local, dalla cartella band-manager/):
 *   docker exec -i local-web-1 php < tests/php/migrate_v12_test.php
 * Percorso dei sorgenti: argomento 1 (default /var/www/html/band/api).
 */

$api = $argv[1] ?? '/var/www/html/band/api';
$root = sys_get_temp_dir() . '/band_mig_' . bin2hex(random_bytes(4));
mkdir("$root/src", 0755, true);
mkdir("$root/data/audio", 0755, true);
mkdir("$root/data/studio", 0755, true);
foreach (glob("$api/src/*.php") as $f) {
    copy($f, "$root/src/" . basename($f));
}
file_put_contents("$root/config.php", "<?php return ['db_path' => '$root/data/test.db', 'secret_key' => 'test'];");
foreach (['Http', 'Db', 'Auth', 'Services', 'Media', 'Enrich', 'Studio', 'Timing', 'Theme', 'Push', 'Notify', 'Routes'] as $file) {
    require "$root/src/$file.php";
}

$fails = 0;
function check(string $name, bool $ok, string $extra = ''): void
{
    global $fails;
    echo ($ok ? 'ok   ' : 'FAIL ') . $name . ($ok || $extra === '' ? '' : " - $extra") . "\n";
    $fails += $ok ? 0 : 1;
}

/** Nuova connessione: Db tiene il PDO in una statica privata. */
function reconnect(): PDO
{
    (new ReflectionProperty(Db::class, 'pdo'))->setValue(null, null);
    return Db::pdo();
}

/** Riporta il DB a com'era alla v11: studio_take senza song_id e con project_id NOT NULL. */
function downgradeToV11(PDO $pdo): void
{
    $pdo->exec('DROP TABLE studio_take');
    $pdo->exec('CREATE TABLE studio_take (
        id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
        title VARCHAR NOT NULL, description VARCHAR, kind VARCHAR NOT NULL,
        original_name VARCHAR NOT NULL, stored_name VARCHAR NOT NULL UNIQUE,
        ext VARCHAR NOT NULL, mime VARCHAR NOT NULL, size INTEGER NOT NULL,
        duration_ms INTEGER, trim_start_ms INTEGER, trim_end_ms INTEGER, peaks TEXT,
        base_take_id INTEGER, offset_ms INTEGER, sync_ms INTEGER, base_start_ms INTEGER,
        base_loop_start_ms INTEGER, base_loop_end_ms INTEGER,
        recorded_in_app BOOLEAN NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)');
    $pdo->exec('PRAGMA user_version=11');
}

$now = '2026-01-01 10:00:00.000000';

// ── Preparazione: DB nuovo (v12), poi riportato alla v11 con dati di esempio ──
$pdo = Db::pdo();
check('DB nuovo creato alla v12', (int)$pdo->query('PRAGMA user_version')->fetchColumn() === 12);
downgradeToV11($pdo);
$pdo->exec("INSERT INTO song (id, artist, title, category, validated, proposed_by_id, last_modified_by_id, created_at, updated_at)
            VALUES (1, 'A', 'Brano', 'proposta', 1, 1, 1, '$now', '$now')");
$pdo->exec("INSERT INTO studio_project (id, title, status, created_by_id, created_at, updated_at, last_activity_at)
            VALUES (5, 'Prova', 'idea', 1, '$now', '$now', '$now')");
$pdo->exec("INSERT INTO studio_take (id, project_id, user_id, title, kind, original_name, stored_name, ext, mime, size, created_at, updated_at)
            VALUES (40, 5, 1, 'Base', 'audio', 'b.mp3', 'takefile', 'mp3', 'audio/mpeg', 3, '$now', '$now')");
$pdo->exec("INSERT INTO studio_take (id, project_id, user_id, title, kind, original_name, stored_name, ext, mime, size, base_take_id, offset_ms, created_at, updated_at)
            VALUES (41, 5, 1, 'Sopra', 'audio', 's.mp3', 'takefile2', 'mp3', 'audio/mpeg', 3, 40, 12, '$now', '$now')");
$pdo->exec("INSERT INTO studio_marker (take_id, user_id, time_ms, label, created_at, updated_at) VALUES (40, 1, 100, 'x', '$now', '$now')");
$pdo->exec("INSERT INTO song_audio (id, song_id, user_id, title, recorded_on, note, original_name, stored_name, ext, mime, size, created_at, updated_at)
            VALUES (7, 1, 2, 'Prova sala', '2026-03-04', 'nota', 'p.m4a', 'audiofile', 'm4a', 'audio/mp4', 5, '$now', '$now')");
$pdo->exec("INSERT INTO song_audio (id, song_id, user_id, title, recorded_on, note, original_name, stored_name, ext, mime, size, created_at, updated_at)
            VALUES (8, 1, 2, 'Senza file', '2026-03-05', NULL, 'q.mp3', 'missingfile', 'mp3', 'audio/mpeg', 5, '$now', '$now')");
file_put_contents("$root/data/audio/audiofile", 'AUDIO');

// ── Migrazione ──
$pdo = reconnect();
check('user_version = 12 dopo la migrazione', (int)$pdo->query('PRAGMA user_version')->fetchColumn() === 12);
$cols = array_column($pdo->query('PRAGMA table_info(studio_take)')->fetchAll(), 'name');
check('studio_take ha song_id', in_array('song_id', $cols, true));
$t40 = Db::one('SELECT * FROM studio_take WHERE id = 40');
$t41 = Db::one('SELECT * FROM studio_take WHERE id = 41');
check('take esistenti: stessi id e progetto', $t40 !== null && (int)$t40['project_id'] === 5 && $t40['song_id'] === null);
check('sovraincisione intatta', $t41 !== null && (int)$t41['base_take_id'] === 40 && (int)$t41['offset_ms'] === 12);
check('marker intatti', (int)Db::one('SELECT COUNT(*) AS n FROM studio_marker WHERE take_id = 40')['n'] === 1);

$conv = Db::one("SELECT * FROM studio_take WHERE stored_name = 'audiofile'");
check('audio con file convertito in contenuto del brano', $conv !== null && (int)$conv['song_id'] === 1 && $conv['project_id'] === null);
check('autore, titolo, tipo e date conservati', $conv !== null && (int)$conv['user_id'] === 2 && $conv['title'] === 'Prova sala'
    && $conv['kind'] === 'audio' && $conv['mime'] === 'audio/mp4' && $conv['created_at'] === $now);
check('descrizione «Registrato il» + nota', $conv !== null && $conv['description'] === "Registrato il 04/03/2026\nnota", (string)($conv['description'] ?? ''));
check('file spostato in data/studio', is_file("$root/data/studio/audiofile") && !is_file("$root/data/audio/audiofile"));
check('riga convertita tolta da song_audio', Db::one('SELECT id FROM song_audio WHERE id = 7') === null);
check('audio senza file rimasto in song_audio', Db::one('SELECT id FROM song_audio WHERE id = 8') !== null);
check('audio senza file non convertito', Db::one("SELECT id FROM studio_take WHERE stored_name = 'missingfile'") === null);

// Vincolo: esattamente un proprietario
$bad = 0;
foreach (['NULL, NULL', '5, 1'] as $owners) {
    try {
        $pdo->exec("INSERT INTO studio_take (project_id, song_id, user_id, title, kind, original_name, stored_name, ext, mime, size, created_at, updated_at)
                    VALUES ($owners, 1, 't', 'audio', 'x', 'u" . (++$bad) . "', 'mp3', 'audio/mpeg', 1, '$now', '$now')");
        check("CHECK rifiuta proprietari ($owners)", false);
    } catch (PDOException $e) {
        check("CHECK rifiuta proprietari ($owners)", true);
    }
}

// Seconda apertura: nessun effetto (migrazione una tantum)
$pdo = reconnect();
check('riapertura: song_audio residuo invariato', (int)Db::one('SELECT COUNT(*) AS n FROM song_audio')['n'] === 1);

// ── Fallimento a metà: DB e file tornano com'erano ──
downgradeToV11($pdo);
$pdo->exec('DELETE FROM song_audio');
// song_audio senza vincoli, per poter inserire una riga che fa fallire la conversione (titolo NULL)
$pdo->exec('DROP TABLE song_audio');
$pdo->exec('CREATE TABLE song_audio (id INTEGER PRIMARY KEY, song_id INTEGER, user_id INTEGER, title VARCHAR, recorded_on VARCHAR,
            note VARCHAR, original_name VARCHAR, stored_name VARCHAR, ext VARCHAR, mime VARCHAR, size INTEGER, created_at DATETIME, updated_at DATETIME)');
$pdo->exec("INSERT INTO song_audio VALUES (20, 1, 2, 'Buono', '2026-03-04', NULL, 'a.mp3', 'okfile', 'mp3', 'audio/mpeg', 5, '$now', '$now')");
$pdo->exec("INSERT INTO song_audio VALUES (21, 1, 2, NULL, '2026-03-04', NULL, 'b.mp3', 'badfile', 'mp3', 'audio/mpeg', 5, '$now', '$now')");
file_put_contents("$root/data/audio/okfile", 'OK');
file_put_contents("$root/data/audio/badfile", 'BAD');
$failed = false;
try {
    reconnect();
} catch (Throwable $e) {
    $failed = true;
}
check('migrazione fallita segnala l\'errore', $failed);
$raw = new PDO("sqlite:$root/data/test.db");
check('fallimento: user_version resta 11', (int)$raw->query('PRAGMA user_version')->fetchColumn() === 11);
check('fallimento: studio_take ancora senza song_id',
    !in_array('song_id', array_column($raw->query('PRAGMA table_info(studio_take)')->fetchAll(PDO::FETCH_ASSOC), 'name'), true));
check('fallimento: song_audio intatto', (int)$raw->query('SELECT COUNT(*) FROM song_audio')->fetchColumn() === 2);
check('fallimento: file riportati in data/audio', is_file("$root/data/audio/okfile") && !is_file("$root/data/studio/okfile")
    && is_file("$root/data/audio/badfile"));

// Pulizia
$raw = null;
exec('rm -rf ' . escapeshellarg($root));

echo $fails === 0 ? "\nTUTTI I TEST OK\n" : "\n$fails TEST FALLITI\n";
exit($fails === 0 ? 0 : 1);
