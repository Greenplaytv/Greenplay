export interface ExtractedEpisodeInfo {
  season?: number;
  episode?: number;
}

const KNOWN_GROUP_PREFIX_RE =
  /^(?:netflix|amazon(?:\s+prime)?|prime(?:\s+video)?|disney\s*\+?|hbo(?:\s+max)?|max|globoplay|apple\s*tv\s*\+?|paramount\s*\+?|star\s*\+?|crunchyroll|telecine|discovery\s*\+?|pluto\s*tv|sbt|record|band|séries|series|filmes|movies|lançamentos|lancamentos|novelas|animes|doramas|kids|infantil|4k|uhd|fhd|hd|sd|legendad[oa]s?|dublad[oa]s?)\s*(?:[-|:•·/]+|\s+-\s+)\s*/i;

const RELEASE_NOISE_RE =
  /\b(?:4k|uhd|fhd|hd|sd|hdr|hdr10|dv|dolby(?:\s+vision|\s+atmos)?|dublado|dublada|dublados|dub|legendado|legendada|legendados|leg|dual(?:\s+audio|\s+áudio)?|nacional|multi|cam|ts|tc|hdrip|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|h\.?264|h\.?265|x\.?264|x\.?265|hevc|av1|aac|ac3|eac3|1080p|720p|2160p|480p|540p)\b/gi;

export function extractYearFromText(raw?: string | number | null): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const text = String(raw).trim();
  if (!text) return undefined;
  const match = text.match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : undefined;
}

export function cleanMediaTitle(raw: string): string {
  let cleaned = String(raw || '').trim();
  if (!cleaned) return '';

  // Remove bracketed list tags such as [LEG], [DUB], [4K], [L], [HDR]
  cleaned = cleaned.replace(/\[[^\]]*\]/g, ' ');
  // Remove parenthetical years and audio/quality tags like (2022), (DUB), (LEG), (HD)
  cleaned = cleaned.replace(/\(\s*(?:19\d{2}|20\d{2})\s*\)/g, ' ');
  cleaned = cleaned.replace(/\b((?:19|20)\d{2})\b(?:\s+[-|•·/]?\s*\1\b)+/g, '$1');
  cleaned = cleaned.replace(
    /\(\s*(?:dub(?:lado|lada)?|leg(?:endado|endada)?|dual|nacional|4k|uhd|fhd|hd|sd|l|d)\s*\)/gi,
    ' ',
  );

  // Strip optional leading group prefix (e.g., "NETFLIX - ", "SERIES | ", "PRIME: ")
  for (let i = 0; i < 2; i++) {
    const next = cleaned.replace(KNOWN_GROUP_PREFIX_RE, '').trim();
    if (next.length >= 2 && next !== cleaned) {
      cleaned = next;
    } else {
      break;
    }
  }

  // Strip trailing pipe/dash release tags and codec/audio markers
  cleaned = cleaned.replace(/\s+[|•·]\s+(?:dub|leg|4k|fhd|hd|sd|dual|nacional).*$/i, ' ');
  cleaned = cleaned.replace(RELEASE_NOISE_RE, ' ');

  // Strip orphaned separators at edges and collapse whitespace
  cleaned = cleaned
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-|:•·/–—]+|[\s\-|:•·/–—]+$/g, '')
    .trim();

  return cleaned.slice(0, 140);
}

export function extractSeasonEpisodeFromText(text?: string | null): ExtractedEpisodeInfo {
  const input = String(text || '').trim();
  if (!input) return {};

  // 1) "Temporada 1 Episódio 2" / "Temp 1 Ep 2" / "Season 1 Episode 2"
  const verbose = input.match(
    /(?:temporada|temp\.?|season)\s*(\d{1,3})\s*(?:[-|:·•,/.\s]+)?(?:epis[oó]dio|ep\.?|episode)\s*(\d{1,4})/i,
  );
  if (verbose) {
    return {
      season: Number(verbose[1]),
      episode: Number(verbose[2]),
    };
  }

  // 2) "S01E02" / "S1 E2" / "S01.E02" / "S01_E02" / "_S01E02_"
  const sxe = input.match(/(?:^|[^a-zA-Z0-9])S(\d{1,3})[\s._·-]*E(\d{1,4})(?=$|[^a-zA-Z0-9])/i);
  if (sxe) {
    return {
      season: Number(sxe[1]),
      episode: Number(sxe[2]),
    };
  }

  // 3) "T1 E2" / "T01E02" / "T01 · E02" / "T01 - E02" / "_T01E02_"
  const txe = input.match(/(?:^|[^a-zA-Z0-9])T(\d{1,3})[\s._·-]*E(\d{1,4})(?=$|[^a-zA-Z0-9])/i);
  if (txe) {
    return {
      season: Number(txe[1]),
      episode: Number(txe[2]),
    };
  }

  // 4) "1x02" / "01X02" / "_1x02_"
  const numx = input.match(/(?:^|[^a-zA-Z0-9])(\d{1,3})\s*[xX]\s*(\d{1,4})(?=$|[^a-zA-Z0-9])/);
  if (numx) {
    return {
      season: Number(numx[1]),
      episode: Number(numx[2]),
    };
  }

  // 5) Fallback: single season or single episode marker
  const onlySeason = input.match(
    /(?:temporada|temp\.?|season)\s*(\d{1,3})(?=$|[^a-zA-Z0-9])|(?:^|[^a-zA-Z0-9])T(\d{1,3})(?=$|[^a-zA-Z0-9])|(?:^|[^a-zA-Z0-9])S(\d{1,3})(?=$|[^a-zA-Z0-9])/i,
  );
  const onlyEp = input.match(
    /(?:epis[oó]dio|ep\.?|episode)\s*(\d{1,4})(?=$|[^a-zA-Z0-9])|(?:^|[^a-zA-Z0-9])E(\d{1,4})(?=$|[^a-zA-Z0-9])/i,
  );

  const season = onlySeason ? Number(onlySeason[1] || onlySeason[2] || onlySeason[3]) : undefined;
  const episode = onlyEp ? Number(onlyEp[1] || onlyEp[2]) : undefined;

  return {
    season: season && Number.isFinite(season) && season > 0 ? season : undefined,
    episode: episode && Number.isFinite(episode) && episode > 0 ? episode : undefined,
  };
}

/**
 * Returns true when a release/file name describes a full-season pack or episode range
 * rather than a single episode subtitle file.
 */
export function isSeasonPackText(text?: string | null): boolean {
  const input = String(text || '').trim();
  if (!input) return false;
  if (
    /(?:full[\s._-]*season|season[\s._-]*pack|complete[\s._-]*season|temporada[\s._-]*completa|all[\s._-]*episodes|\bpack\b)/i.test(
      input,
    )
  ) {
    return true;
  }
  // Range like E01-E08, E01-08, S02E01-E08, 01-08 after season marker
  if (/E\d{1,3}[\s._-]*-[\s._-]*E?\d{1,3}(?=$|[^a-zA-Z0-9])/i.test(input)) {
    return true;
  }
  // "Complete" paired with season marker and no specific episode
  if (/\bcomplete\b/i.test(input) && /(?:season|temporada|(?:^|[^a-zA-Z0-9])S\d{1,3}(?=$|[^a-zA-Z0-9]))/i.test(input)) {
    const parsed = extractSeasonEpisodeFromText(input);
    if (!parsed.episode) return true;
  }
  return false;
}

export function resolveEffectiveSeasonEpisode(params: {
  seasonNumber?: number;
  episodeNumber?: number;
  texts?: Array<string | undefined | null>;
}): ExtractedEpisodeInfo {
  let season =
    typeof params.seasonNumber === 'number' && Number.isFinite(params.seasonNumber) && params.seasonNumber > 0
      ? Math.floor(params.seasonNumber)
      : undefined;
  let episode =
    typeof params.episodeNumber === 'number' && Number.isFinite(params.episodeNumber) && params.episodeNumber > 0
      ? Math.floor(params.episodeNumber)
      : undefined;

  if (season && episode) {
    return {season, episode};
  }

  for (const text of params.texts || []) {
    if (!text) continue;
    const extracted = extractSeasonEpisodeFromText(text);
    if (!season && extracted.season && extracted.season > 0) {
      season = extracted.season;
    }
    if (!episode && extracted.episode && extracted.episode > 0) {
      episode = extracted.episode;
    }
    if (season && episode) break;
  }

  return {season, episode};
}

export function formatSubtitleReasonMessage(
  reason?: string,
  upstreamStatus?: number,
  detail?: string,
): string {
  if (detail && detail.trim()) {
    return detail.trim();
  }
  if (upstreamStatus && upstreamStatus >= 400) {
    if (upstreamStatus === 429) return 'Limite diário atingido';
    return `API respondeu ${upstreamStatus}`;
  }
  switch (reason) {
    case 'missing_key':
      return 'Chave da API não configurada';
    case 'unidentified_title':
      return 'Título não identificado';
    case 'missing_episode':
      return 'Temporada/episódio não identificados';
    case 'rate_limit':
      return 'Limite diário atingido';
    case 'timeout':
      return 'Tempo esgotado na API';
    case 'api_error':
    case 'upstream_error':
      return 'Erro ao consultar legendas';
    case 'no_pt_subtitle':
    case 'not_found':
    default:
      return 'Sem legenda em português';
  }
}

export interface ParsedWebVttCue {
  startMs: number;
  endMs: number;
  text: string;
}

function parseTimestampToMs(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  // Support HH:MM:SS.mmm, H:MM:SS.mmm, HH:MM:SS.mm, or MM:SS.mmm
  const hms = cleaned.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (hms) {
    const hh = Number(hms[1]);
    const mm = Number(hms[2]);
    const ss = Number(hms[3]);
    if (mm >= 60 || ss >= 60) return null;
    const msStr = (hms[4] || '0').padEnd(3, '0').slice(0, 3);
    return hh * 3600000 + mm * 60000 + ss * 1000 + Number(msStr);
  }
  const ms = cleaned.match(/^(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/);
  if (ms) {
    const mm = Number(ms[1]);
    const ss = Number(ms[2]);
    if (ss >= 60) return null;
    const fracStr = (ms[3] || '0').padEnd(3, '0').slice(0, 3);
    return mm * 60000 + ss * 1000 + Number(fracStr);
  }
  return null;
}

export function formatMsAsVttTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hh = Math.floor(safe / 3600000);
  const mm = Math.floor((safe % 3600000) / 60000);
  const ss = Math.floor((safe % 60000) / 1000);
  const mmm = safe % 1000;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(mmm).padStart(3, '0')}`;
}

function sanitizeCueText(raw: string): string {
  let text = raw
    // Remove ASS/SSA override blocks like {\an8}, {\pos(...)}, {\i1}
    .replace(/\{[^}]*\}/g, '')
    // Replace non-breaking control chars (except newlines/tabs)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // Strip dangerous container tags with their contents if ever present
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    // Convert <br> to newline
    .replace(/<br\s*\/?>/gi, '\n')
    // Strip all HTML/XML tags except safe WebVTT inline formatting (<i>, <b>, <u>)
    .replace(/<\/?([a-zA-Z0-9-]+)(?:\s+[^>]*)?>/g, (full, tag: string) => {
      const lower = tag.toLowerCase();
      if (lower === 'i' || lower === 'b' || lower === 'u') {
        return full.startsWith('</') ? `</${lower}>` : `<${lower}>`;
      }
      return '';
    });

  // Remove orphaned lines that are empty whitespace and trim
  text = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();

  return text;
}

/**
 * Parses SRT or WebVTT text into clean, validated cues:
 * strips BOM, sequence numbers, NOTE/STYLE blocks, invalid timestamps, and unsafe markup.
 */
export function parseWebVttCues(raw: string): ParsedWebVttCue[] {
  const normalized = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const cues: ParsedWebVttCue[] = [];

  for (const block of blocks) {
    const rawLines = block.split('\n').map((l) => l.replace(/\uFEFF/g, '').trimEnd());
    if (rawLines.length === 0) continue;

    const firstTrimmed = rawLines[0].trim();
    if (!firstTrimmed) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/i.test(firstTrimmed)) {
      continue;
    }

    // Find the timing arrow line (skipping SRT numeric sequence numbers or cue identifiers)
    let timingIdx = -1;
    for (let i = 0; i < Math.min(rawLines.length, 3); i++) {
      if (rawLines[i].includes('-->')) {
        timingIdx = i;
        break;
      }
    }
    if (timingIdx === -1) continue;

    const timingLine = rawLines[timingIdx].trim();
    const arrowIdx = timingLine.indexOf('-->');
    if (arrowIdx === -1) continue;

    const leftPart = timingLine.slice(0, arrowIdx).trim();
    const rightTokens = timingLine
      .slice(arrowIdx + 3)
      .trim()
      .split(/\s+/);
    const rightPart = rightTokens[0] || '';

    const startMs = parseTimestampToMs(leftPart);
    const endMs = parseTimestampToMs(rightPart);
    if (startMs === null || endMs === null || endMs <= startMs) {
      continue;
    }

    const bodyText = sanitizeCueText(rawLines.slice(timingIdx + 1).join('\n'));
    if (!bodyText) continue;

    cues.push({startMs, endMs, text: bodyText});
  }

  cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return cues;
}

/**
 * Serializes validated cues into standards-compliant WebVTT with optional sync offset in seconds.
 */
export function buildCleanWebVtt(cues: ParsedWebVttCue[], offsetSeconds = 0): string {
  const shiftMs = Math.round((Number.isFinite(offsetSeconds) ? offsetSeconds : 0) * 1000);
  const out: string[] = [];

  for (const cue of cues) {
    const startMs = cue.startMs + shiftMs;
    const endMs = cue.endMs + shiftMs;
    if (endMs <= 0) continue;
    const clampedStart = Math.max(0, startMs);
    if (endMs <= clampedStart) continue;
    out.push(
      `${formatMsAsVttTimestamp(clampedStart)} --> ${formatMsAsVttTimestamp(endMs)}\n${cue.text}`,
    );
  }

  if (out.length === 0) return 'WEBVTT\n\n';
  return `WEBVTT\n\n${out.join('\n\n')}\n`;
}

export function countWebVttCues(raw: string): number {
  return parseWebVttCues(raw).length;
}

