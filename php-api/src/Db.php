<?php
declare(strict_types=1);

final class Config
{
    private static ?array $cfg = null;

    public static function get(string $key): string
    {
        if (self::$cfg === null) {
            $file = dirname(__DIR__) . '/config.php';
            if (!is_file($file)) {
                Http::fail(500, 'Configurazione mancante');
            }
            self::$cfg = require $file;
        }
        return (string)(self::$cfg[$key] ?? '');
    }
}

final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo !== null) {
            return self::$pdo;
        }
        $path = Config::get('db_path');
        $dir = dirname($path);
        if (!is_dir($dir)) {
            mkdir($dir, 0755, true);
        }
        $pdo = new PDO('sqlite:' . $path, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $pdo->exec('PRAGMA busy_timeout=5000');
        // Come SQLAlchemy/SQLite oggi: FK non applicate dal DB, il cascade e' esplicito nel codice.
        $pdo->exec('PRAGMA foreign_keys=OFF');
        self::$pdo = $pdo;
        self::init($pdo);
        return $pdo;
    }

    public static function all(string $sql, array $params = []): array
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($params);
        return $st->fetchAll();
    }

    public static function one(string $sql, array $params = []): ?array
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($params);
        $row = $st->fetch();
        return $row === false ? null : $row;
    }

    public static function exec(string $sql, array $params = []): int
    {
        $st = self::pdo()->prepare($sql);
        $st->execute($params);
        return $st->rowCount();
    }

    public static function insert(string $sql, array $params = []): int
    {
        self::exec($sql, $params);
        return (int)self::pdo()->lastInsertId();
    }

    /** Timestamp UTC nel formato scritto da SQLModel: "Y-m-d H:i:s.u". */
    public static function now(): string
    {
        $t = microtime(true);
        return gmdate('Y-m-d H:i:s', (int)$t) . '.' . sprintf('%06d', (int)(($t - floor($t)) * 1000000));
    }

    /** Timestamp UTC (stesso formato di now()) tra $seconds secondi. */
    public static function future(int $seconds): string
    {
        $t = microtime(true) + $seconds;
        return gmdate('Y-m-d H:i:s', (int)$t) . '.' . sprintf('%06d', (int)(($t - floor($t)) * 1000000));
    }

    /** ISO 8601 senza timezone, come l'output di FastAPI ("T" al posto dello spazio). */
    public static function iso(string $dbDate): string
    {
        return str_replace(' ', 'T', $dbDate);
    }

    /** File spostati dalla migrazione corrente ([da, a]), da riportare indietro se la transazione fallisce. */
    private static array $renamed = [];

    private static function init(PDO $pdo): void
    {
        if ((int)$pdo->query('PRAGMA user_version')->fetchColumn() >= 12) {
            return;
        }
        $pdo->exec('BEGIN IMMEDIATE');
        self::$renamed = [];
        try {
            // Un'altra richiesta puo' aver inizializzato mentre aspettavamo il lock.
            $version = (int)$pdo->query('PRAGMA user_version')->fetchColumn();
            if ($version >= 12) {
                $pdo->exec('COMMIT');
                return;
            }
            if ($version < 1) {
                foreach (self::schema() as $ddl) {
                    $pdo->exec($ddl);
                }
                // Migrazione sicura per DB creati prima di chords_text
                try {
                    $pdo->exec('ALTER TABLE song ADD COLUMN chords_text TEXT');
                } catch (Throwable $e) {
                    // colonna gia' presente
                }
                self::seed($pdo);
            }
            if ($version < 2) {
                self::migrateV2($pdo);
            }
            if ($version < 3) {
                self::migrateV3($pdo);
            }
            self::migrateV4($pdo);
            self::migrateV5($pdo);
            self::migrateV6($pdo);
            self::migrateV7($pdo);
            self::migrateV8($pdo);
            self::migrateV9($pdo);
            self::migrateV10($pdo);
            self::migrateV11($pdo);
            if ($version < 12) {
                self::migrateV12($pdo);
            }
            $pdo->exec('PRAGMA user_version=12');
            $pdo->exec('COMMIT');
            self::$renamed = [];
        } catch (Throwable $e) {
            $pdo->exec('ROLLBACK');
            foreach (array_reverse(self::$renamed) as [$from, $to]) {
                @rename($to, $from);
            }
            self::$renamed = [];
            throw $e;
        }
    }

    /**
     * Contenuti anche nei brani del repertorio: studio_take appartiene a un brano di prova (project_id)
     * oppure a un brano (song_id), mai a entrambi. Gli audio delle cover (song_audio) diventano contenuti
     * del brano: il file passa da data/audio/ a data/studio/; un audio senza file resta in song_audio.
     */
    private static function migrateV12(PDO $pdo): void
    {
        $cols = array_column($pdo->query('PRAGMA table_info(studio_take)')->fetchAll(), 'name');
        if (!in_array('song_id', $cols, true)) {
            $keep = 'id, project_id, user_id, title, description, kind, original_name, stored_name, ext, mime, size,
                     duration_ms, trim_start_ms, trim_end_ms, peaks, base_take_id, offset_ms, sync_ms, base_start_ms,
                     base_loop_start_ms, base_loop_end_ms, recorded_in_app, created_at, updated_at';
            $pdo->exec('CREATE TABLE studio_take_new (
                id INTEGER PRIMARY KEY, project_id INTEGER, song_id INTEGER, user_id INTEGER NOT NULL,
                title VARCHAR NOT NULL, description VARCHAR,
                kind VARCHAR NOT NULL,
                original_name VARCHAR NOT NULL, stored_name VARCHAR NOT NULL UNIQUE,
                ext VARCHAR NOT NULL, mime VARCHAR NOT NULL, size INTEGER NOT NULL,
                duration_ms INTEGER,
                trim_start_ms INTEGER, trim_end_ms INTEGER,
                peaks TEXT,
                base_take_id INTEGER, offset_ms INTEGER,
                sync_ms INTEGER, base_start_ms INTEGER,
                base_loop_start_ms INTEGER, base_loop_end_ms INTEGER,
                recorded_in_app BOOLEAN NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL,
                CHECK ((project_id IS NULL) <> (song_id IS NULL)))');
            $pdo->exec("INSERT INTO studio_take_new ($keep) SELECT $keep FROM studio_take");
            $pdo->exec('DROP TABLE studio_take');
            $pdo->exec('ALTER TABLE studio_take_new RENAME TO studio_take');
            $pdo->exec('CREATE INDEX IF NOT EXISTS ix_studio_take_project ON studio_take (project_id)');
            $pdo->exec('CREATE INDEX IF NOT EXISTS ix_studio_take_base ON studio_take (base_take_id)');
        }
        $pdo->exec('CREATE INDEX IF NOT EXISTS ix_studio_take_song ON studio_take (song_id)');

        $rows = $pdo->query('SELECT * FROM song_audio ORDER BY id')->fetchAll();
        if ($rows === []) {
            return;
        }
        $dir = Media::studioDir();
        if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
            throw new RuntimeException('Cartella dei contenuti non disponibile');
        }
        foreach ($rows as $a) {
            $from = Media::audioPath($a['stored_name']);
            $to = Media::studioPath($a['stored_name']);
            if (!is_file($from) || !@rename($from, $to)) {
                Http::log("migrateV12: audio {$a['id']} non convertito, file mancante o non spostabile");
                continue;
            }
            self::$renamed[] = [$from, $to];
            Studio::insertAudioAsTake('song_id', (int)$a['song_id'], $a);
            $pdo->prepare('DELETE FROM song_audio WHERE id = ?')->execute([$a['id']]);
        }
    }

    /** Inviti, reset password, email utente, invalidazione JWT, rate limit. */
    private static function migrateV2(PDO $pdo): void
    {
        $dup = $pdo->query('SELECT lower(username) AS u, COUNT(*) AS n FROM "user" GROUP BY lower(username) HAVING n > 1')->fetch();
        if ($dup !== false) {
            throw new RuntimeException('Migrazione v2 bloccata: username duplicati ignorando le maiuscole (' . $dup['u'] . ')');
        }
        foreach ([
            'ALTER TABLE "user" ADD COLUMN email VARCHAR',
            'ALTER TABLE "user" ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0',
            'ALTER TABLE "user" ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT 0',
            'CREATE UNIQUE INDEX IF NOT EXISTS ix_user_username_nocase ON "user" (username COLLATE NOCASE)',
            'CREATE UNIQUE INDEX IF NOT EXISTS ix_user_email_nocase ON "user" (email COLLATE NOCASE) WHERE email IS NOT NULL',
            'CREATE TABLE IF NOT EXISTS invite (
                id INTEGER PRIMARY KEY, token_hash VARCHAR NOT NULL UNIQUE, role VARCHAR NOT NULL,
                created_by_id INTEGER NOT NULL, created_at DATETIME NOT NULL, expires_at DATETIME NOT NULL,
                used_at DATETIME, used_by_id INTEGER, revoked_at DATETIME)',
            'CREATE TABLE IF NOT EXISTS password_reset (
                id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, token_hash VARCHAR NOT NULL UNIQUE,
                created_at DATETIME NOT NULL, expires_at DATETIME NOT NULL, used_at DATETIME,
                created_by_admin_id INTEGER)',
            'CREATE TABLE IF NOT EXISTS rate_hit (id INTEGER PRIMARY KEY, bucket VARCHAR NOT NULL, ts INTEGER NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_rate_hit_bucket ON rate_hit (bucket, ts)',
        ] as $ddl) {
            $pdo->exec($ddl);
        }
    }

    /** Video e audio delle prove collegati ai brani. */
    private static function migrateV3(PDO $pdo): void
    {
        foreach ([
            'CREATE TABLE IF NOT EXISTS song_video (
                id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                url VARCHAR NOT NULL, title VARCHAR NOT NULL, recorded_on VARCHAR NOT NULL,
                note VARCHAR, thumb_url VARCHAR, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_song_video_song ON song_video (song_id)',
            'CREATE TABLE IF NOT EXISTS song_audio (
                id INTEGER PRIMARY KEY, song_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                title VARCHAR NOT NULL, recorded_on VARCHAR NOT NULL, note VARCHAR,
                original_name VARCHAR NOT NULL, stored_name VARCHAR NOT NULL UNIQUE,
                ext VARCHAR NOT NULL, mime VARCHAR NOT NULL, size INTEGER NOT NULL,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_song_audio_song ON song_audio (song_id)',
        ] as $ddl) {
            $pdo->exec($ddl);
        }
    }

    /** Origine del testo: NULL = automatico (lyrics.ovh), 'manual' = scritto a mano o da OCR. */
    private static function migrateV4(PDO $pdo): void
    {
        try {
            $pdo->exec('ALTER TABLE song ADD COLUMN lyrics_source VARCHAR');
        } catch (Throwable $e) {
            // colonna gia' presente
        }
    }

    /**
     * unverified = brano inserito a mano perche' non trovato online (es. inedito);
     * cover_video_id = video di prova scelto come copertina (NULL = il piu' recente).
     */
    private static function migrateV5(PDO $pdo): void
    {
        foreach ([
            'ALTER TABLE song ADD COLUMN unverified BOOLEAN NOT NULL DEFAULT 0',
            'ALTER TABLE song ADD COLUMN cover_video_id INTEGER',
        ] as $ddl) {
            try {
                $pdo->exec($ddl);
            } catch (Throwable $e) {
                // colonna gia' presente
            }
        }
        // I brani gia' inseriti con "Inserisci comunque" avevano solo validation_error valorizzato
        // senza essere passati dalla pipeline: non si distinguono dagli errori reali, restano come sono.
    }

    /**
     * Sala prove: brani di prova (studio_project) con contenuti audio/video (studio_take),
     * marker su un istante (studio_marker) e commenti (studio_comment). Solo tabelle nuove.
     */
    private static function migrateV6(PDO $pdo): void
    {
        foreach ([
            'CREATE TABLE IF NOT EXISTS studio_project (
                id INTEGER PRIMARY KEY,
                title VARCHAR NOT NULL, description VARCHAR,
                status VARCHAR NOT NULL DEFAULT \'idea\',
                bpm INTEGER, music_key VARCHAR,
                created_by_id INTEGER NOT NULL,
                song_id INTEGER,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL,
                last_activity_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_project_status ON studio_project (status)',
            'CREATE INDEX IF NOT EXISTS ix_studio_project_song ON studio_project (song_id)',
            'CREATE TABLE IF NOT EXISTS studio_take (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                title VARCHAR NOT NULL, description VARCHAR,
                kind VARCHAR NOT NULL,
                original_name VARCHAR NOT NULL, stored_name VARCHAR NOT NULL UNIQUE,
                ext VARCHAR NOT NULL, mime VARCHAR NOT NULL, size INTEGER NOT NULL,
                duration_ms INTEGER,
                trim_start_ms INTEGER, trim_end_ms INTEGER,
                peaks TEXT,
                base_take_id INTEGER, offset_ms INTEGER,
                sync_ms INTEGER, base_start_ms INTEGER,
                base_loop_start_ms INTEGER, base_loop_end_ms INTEGER,
                recorded_in_app BOOLEAN NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_take_project ON studio_take (project_id)',
            'CREATE INDEX IF NOT EXISTS ix_studio_take_base ON studio_take (base_take_id)',
            'CREATE TABLE IF NOT EXISTS studio_marker (
                id INTEGER PRIMARY KEY, take_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                time_ms INTEGER NOT NULL, label VARCHAR NOT NULL,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_marker_take ON studio_marker (take_id)',
            'CREATE TABLE IF NOT EXISTS studio_comment (
                id INTEGER PRIMARY KEY, take_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                content VARCHAR NOT NULL,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_comment_take ON studio_comment (take_id)',
        ] as $ddl) {
            $pdo->exec($ddl);
        }
        // Nome della band: precompila l'artista dei brani promossi dalla Sala prove
        $pdo->exec("INSERT OR IGNORE INTO appsetting (\"key\", value) VALUES ('band_name', '')");
    }

    /**
     * Sala prove: testo del brano di prova, commenti e link video a livello di progetto.
     * Tabelle separate da comment/song_video (song_id NOT NULL), stesse colonne per copiare i dati.
     */
    private static function migrateV7(PDO $pdo): void
    {
        try {
            $pdo->exec('ALTER TABLE studio_project ADD COLUMN lyrics TEXT');
        } catch (Throwable $e) {
            // colonna gia' presente
        }
        foreach ([
            'CREATE TABLE IF NOT EXISTS studio_project_comment (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                content VARCHAR NOT NULL, parent_id INTEGER,
                created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_project_comment_project ON studio_project_comment (project_id)',
            'CREATE TABLE IF NOT EXISTS studio_project_video (
                id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                url VARCHAR NOT NULL, title VARCHAR NOT NULL, recorded_on VARCHAR NOT NULL,
                note VARCHAR, thumb_url VARCHAR, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)',
            'CREATE INDEX IF NOT EXISTS ix_studio_project_video_project ON studio_project_video (project_id)',
        ] as $ddl) {
            $pdo->exec($ddl);
        }
    }

    /** v8: tema dell'aspetto scelto dall'utente (JSON validato da Theme::validate). */
    private static function migrateV8(PDO $pdo): void
    {
        try {
            $pdo->exec('ALTER TABLE "user" ADD COLUMN theme TEXT');
        } catch (Throwable $e) {
            // colonna gia' presente
        }
    }

    /** Notifiche: sottoscrizioni Web Push, storico per utente, preferenze. */
    private static function migrateV9(PDO $pdo): void
    {
        $pdo->exec('CREATE TABLE IF NOT EXISTS push_subscription (
            id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT, created_at DATETIME NOT NULL,
            last_ok_at DATETIME, fail_count INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(user_id) REFERENCES "user" (id))');
        $pdo->exec('CREATE INDEX IF NOT EXISTS ix_push_sub_user ON push_subscription (user_id)');
        $pdo->exec('CREATE TABLE IF NOT EXISTS notification (
            id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
            target_type TEXT, target_id INTEGER, group_key TEXT NOT NULL, actors TEXT NOT NULL,
            count INTEGER NOT NULL DEFAULT 1, title TEXT NOT NULL, excerpt TEXT, url TEXT NOT NULL,
            created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, read_at DATETIME, pushed_at DATETIME,
            FOREIGN KEY(user_id) REFERENCES "user" (id))');
        $pdo->exec('CREATE INDEX IF NOT EXISTS ix_notif_user ON notification (user_id, id)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS ix_notif_group ON notification (user_id, group_key, read_at)');
        $pdo->exec('CREATE INDEX IF NOT EXISTS ix_notif_target ON notification (target_type, target_id)');
        try {
            $pdo->exec('ALTER TABLE "user" ADD COLUMN notify_prefs TEXT');
        } catch (Throwable $e) {
            // colonna gia' presente
        }
    }

    /** v10: copertina caricata (cover e brani di prova) e sorgente scelta per la copertina delle cover. */
    private static function migrateV10(PDO $pdo): void
    {
        foreach ([
            'ALTER TABLE song ADD COLUMN cover_image TEXT',
            'ALTER TABLE song ADD COLUMN cover_pref TEXT',
            'ALTER TABLE studio_project ADD COLUMN cover_image TEXT',
        ] as $ddl) {
            try {
                $pdo->exec($ddl);
            } catch (Throwable $e) {
                // colonna gia' presente
            }
        }
        // Chi aveva scelto un video (possibile solo senza copertina Genius) mantiene la scelta
        $pdo->exec("UPDATE song SET cover_pref = 'video' WHERE cover_pref IS NULL AND cover_video_id IS NOT NULL AND (cover_url IS NULL OR cover_url = '')");
    }

    /** v11: tempi delle righe del testo (teleprompter sincronizzato) e velocita' condivisa. */
    private static function migrateV11(PDO $pdo): void
    {
        foreach (['song', 'studio_project'] as $t) {
            foreach (['lyrics_timing TEXT', 'tp_speed INTEGER', 'tp_speed_at TEXT'] as $col) {
                try {
                    $pdo->exec("ALTER TABLE $t ADD COLUMN $col");
                } catch (Throwable $e) {
                    // colonna gia' presente
                }
            }
        }
    }

    private static function schema(): array
    {
        return [
            'CREATE TABLE IF NOT EXISTS "user" (
                id INTEGER NOT NULL, username VARCHAR NOT NULL, password_hash VARCHAR NOT NULL,
                role VARCHAR NOT NULL, created_at DATETIME NOT NULL, PRIMARY KEY (id))',
            'CREATE UNIQUE INDEX IF NOT EXISTS ix_user_username ON "user" (username)',
            'CREATE TABLE IF NOT EXISTS song (
                id INTEGER NOT NULL, artist VARCHAR NOT NULL, title VARCHAR NOT NULL, category VARCHAR NOT NULL,
                validated BOOLEAN NOT NULL, validation_error VARCHAR, lyrics VARCHAR, chords_url VARCHAR,
                youtube_url VARCHAR, cover_url VARCHAR, proposed_by_id INTEGER NOT NULL,
                last_modified_by_id INTEGER NOT NULL, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL,
                chords_text TEXT, PRIMARY KEY (id),
                FOREIGN KEY(proposed_by_id) REFERENCES "user" (id),
                FOREIGN KEY(last_modified_by_id) REFERENCES "user" (id))',
            'CREATE TABLE IF NOT EXISTS appsetting ("key" VARCHAR NOT NULL, value VARCHAR NOT NULL, PRIMARY KEY ("key"))',
            'CREATE TABLE IF NOT EXISTS comment (
                id INTEGER NOT NULL, song_id INTEGER NOT NULL, user_id INTEGER NOT NULL, content VARCHAR NOT NULL,
                parent_id INTEGER, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, PRIMARY KEY (id),
                FOREIGN KEY(song_id) REFERENCES song (id), FOREIGN KEY(user_id) REFERENCES "user" (id),
                FOREIGN KEY(parent_id) REFERENCES comment (id))',
            'CREATE INDEX IF NOT EXISTS ix_comment_song_id ON comment (song_id)',
            'CREATE TABLE IF NOT EXISTS songlike (
                id INTEGER NOT NULL, song_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (id),
                FOREIGN KEY(song_id) REFERENCES song (id), FOREIGN KEY(user_id) REFERENCES "user" (id))',
            'CREATE INDEX IF NOT EXISTS ix_songlike_song_id ON songlike (song_id)',
            'CREATE UNIQUE INDEX IF NOT EXISTS uq_songlike ON songlike (song_id, user_id)',
        ];
    }

    private static function seed(PDO $pdo): void
    {
        if ($pdo->query('SELECT COUNT(*) FROM "user"')->fetchColumn() == 0) {
            $st = $pdo->prepare('INSERT INTO "user" (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)');
            $st->execute(['admin', password_hash('admin123', PASSWORD_BCRYPT), 'admin', self::now()]);
        }
        $st = $pdo->prepare('INSERT OR IGNORE INTO appsetting ("key", value) VALUES (?, ?)');
        foreach (['groq_api_key' => '', 'genius_api_key' => '', 'chords_enabled' => 'false'] as $k => $v) {
            $st->execute([$k, $v]);
        }
    }
}
