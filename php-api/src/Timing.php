<?php
declare(strict_types=1);

/**
 * Sincronizzazione del testo (teleprompter a tempo): per ogni riga cantata la chiave del testo e
 * l'istante in ms. L'abbinamento riga <-> tempo si ricalcola sempre nel client dal testo corrente.
 */
final class Timing
{
    public const MAX_LINES = 1000;
    public const MAX_BYTES = 100000;
    public const MAX_MS = 3600000;
    public const SPEED_MIN = 4;
    public const SPEED_MAX = 60;
    private const SOURCES = ['lrclib', 'tap', 'mixed'];

    /** Valida e normalizza; null = nessuna sincronizzazione. Errori 422. */
    public static function validate(mixed $v): ?array
    {
        if ($v === null) {
            return null;
        }
        if (!is_array($v) || !is_array($v['lines'] ?? null) || !array_is_list($v['lines'])) {
            Http::fail(422, 'Sincronizzazione non valida');
        }
        $lines = $v['lines'];
        if (count($lines) > self::MAX_LINES) {
            Http::fail(422, 'Troppe righe nella sincronizzazione (max ' . self::MAX_LINES . ')');
        }
        $out = [];
        $prev = -1;
        foreach ($lines as $l) {
            if (!is_array($l) || !is_string($l['k'] ?? null) || !array_key_exists('t', $l)) {
                Http::fail(422, 'Riga della sincronizzazione non valida');
            }
            $t = $l['t'];
            if ($t !== null) {
                if (!is_int($t) || $t < 0 || $t > self::MAX_MS) {
                    Http::fail(422, 'Tempo di una riga non valido');
                }
                if ($t < $prev) {
                    Http::fail(422, 'I tempi delle righe devono essere in ordine');
                }
                $prev = $t;
            }
            $out[] = ['k' => mb_substr($l['k'], 0, 200), 't' => $t];
        }
        $src = in_array($v['src'] ?? null, self::SOURCES, true) ? $v['src'] : 'tap';
        $timing = ['v' => 1, 'src' => $src, 'lines' => $out];
        if (strlen(self::encode($timing)) > self::MAX_BYTES) {
            Http::fail(422, 'Sincronizzazione troppo grande');
        }
        return $timing;
    }

    public static function encode(?array $timing): ?string
    {
        return $timing === null ? null : json_encode($timing, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }

    public static function decode(?string $json): ?array
    {
        if ($json === null || $json === '') {
            return null;
        }
        $v = json_decode($json, true);
        return is_array($v) ? $v : null;
    }

    /** Campi esposti da songOut/projectOut. */
    public static function out(array $row): array
    {
        return [
            'lyrics_timing' => self::decode($row['lyrics_timing'] ?? null),
            'tp_speed' => isset($row['tp_speed']) ? (int)$row['tp_speed'] : null,
            'tp_speed_at' => isset($row['tp_speed_at']) ? Db::iso($row['tp_speed_at']) : null,
        ];
    }

    /** Body { timing } di PUT …/timing: il valore normalizzato, codificato per la colonna. */
    public static function fromBody(): ?string
    {
        $raw = file_get_contents('php://input');
        $data = json_decode($raw === false || trim($raw) === '' ? '{}' : $raw, true);
        if (!is_array($data) || !array_key_exists('timing', $data)) {
            Http::fail(422, 'Campo obbligatorio mancante: timing');
        }
        return self::encode(self::validate($data['timing']));
    }

    /** Body { speed } di PUT …/tp-speed. */
    public static function speedFromBody(): int
    {
        $b = Http::body(['speed' => 'int']);
        if ($b['speed'] < self::SPEED_MIN || $b['speed'] > self::SPEED_MAX) {
            Http::fail(400, 'Velocità non valida (da ' . self::SPEED_MIN . ' a ' . self::SPEED_MAX . ' righe al minuto)');
        }
        return $b['speed'];
    }
}

/** Testi sincronizzati da LRCLIB (pubblico, senza chiave). Gli si mandano solo artista e titolo. */
final class Lrclib
{
    private const BASE = 'https://lrclib.net/api/search';

    /** @return array<int,array<string,mixed>>|null null se il servizio non risponde */
    public static function search(string $artist, string $title): ?array
    {
        $rows = self::query(['track_name' => $title, 'artist_name' => $artist]);
        if ($rows === null) {
            return null;
        }
        if ($rows === []) {
            $rows = self::query(['q' => trim("$artist $title")]) ?? [];
        }
        $norm = static fn(string $s): string => trim((string)preg_replace('/[^\p{L}\p{N}]+/u', ' ', mb_strtolower($s)));
        $want = $norm($title);
        $out = [];
        foreach ($rows as $r) {
            if (!is_array($r) || ($r['instrumental'] ?? false) === true) {
                continue;
            }
            $lrc = is_string($r['syncedLyrics'] ?? null) && trim($r['syncedLyrics']) !== '' ? $r['syncedLyrics'] : null;
            $t = (string)($r['trackName'] ?? $r['name'] ?? '');
            similar_text($want, $norm($t), $pct);
            $out[] = [
                'id' => (int)($r['id'] ?? 0),
                'artist' => (string)($r['artistName'] ?? ''),
                'title' => $t,
                'album' => (string)($r['albumName'] ?? ''),
                'duration_s' => isset($r['duration']) && is_numeric($r['duration']) ? (int)round((float)$r['duration']) : null,
                'synced' => $lrc !== null,
                'lrc' => $lrc,
                '_score' => ($lrc !== null ? 1000 : 0) + $pct,
            ];
        }
        usort($out, static fn(array $a, array $b): int => $b['_score'] <=> $a['_score']);
        return array_map(static function (array $r): array {
            unset($r['_score']);
            return $r;
        }, array_slice($out, 0, 5));
    }

    private static function query(array $params): ?array
    {
        [$status, $body] = Curl::request('GET', self::BASE . '?' . http_build_query($params), ['Accept: application/json'], null, 10);
        if ($status !== 200 || $body === null) {
            Http::log("lrclib: status $status");
            return null;
        }
        $data = json_decode($body, true);
        return is_array($data) ? $data : [];
    }
}
