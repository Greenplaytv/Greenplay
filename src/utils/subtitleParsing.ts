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

  // 2) "S01E02" / "S1 E2" / "S01.E02" / "S01-E02"
  const sxe = input.match(/\bS(\d{1,3})[\s._·-]*E(\d{1,4})\b/i);
  if (sxe) {
    return {
      season: Number(sxe[1]),
      episode: Number(sxe[2]),
    };
  }

  // 3) "T1 E2" / "T01E02" / "T01 · E02" / "T01 - E02"
  const txe = input.match(/\bT(\d{1,3})[\s._·-]*E(\d{1,4})\b/i);
  if (txe) {
    return {
      season: Number(txe[1]),
      episode: Number(txe[2]),
    };
  }

  // 4) "1x02" / "01X02"
  const numx = input.match(/\b(\d{1,3})\s*[xX]\s*(\d{1,4})\b/);
  if (numx) {
    return {
      season: Number(numx[1]),
      episode: Number(numx[2]),
    };
  }

  // 5) Fallback: single season or single episode marker
  const onlySeason = input.match(/(?:temporada|temp\.?|season)\s*(\d{1,3})\b|\bT(\d{1,3})\b/i);
  const onlyEp = input.match(/(?:epis[oó]dio|ep\.?|episode)\s*(\d{1,4})\b|\bE(\d{1,4})\b/i);

  const season = onlySeason ? Number(onlySeason[1] || onlySeason[2]) : undefined;
  const episode = onlyEp ? Number(onlyEp[1] || onlyEp[2]) : undefined;

  return {
    season: season && Number.isFinite(season) && season > 0 ? season : undefined,
    episode: episode && Number.isFinite(episode) && episode > 0 ? episode : undefined,
  };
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
