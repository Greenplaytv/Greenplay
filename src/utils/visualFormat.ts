import type {MediaItem} from '../types/catalog';

const EMOJI_AND_DECOR_REGEX =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]+/gu;

const LOWERCASE_WORDS = new Set([
  'a',
  'as',
  'com',
  'da',
  'das',
  'de',
  'do',
  'dos',
  'e',
  'em',
  'na',
  'nas',
  'no',
  'nos',
  'o',
  'os',
  'ou',
  'para',
  'por',
  'sem',
]);

const UPPERCASE_TOKENS = new Set([
  '24h',
  '4k',
  '8k',
  'bbc',
  'cnn',
  'espn',
  'fhd',
  'fox',
  'globo',
  'hbo',
  'hd',
  'imdb',
  'iptv',
  'nba',
  'nfl',
  'ppv',
  'sbt',
  'sd',
  'tnt',
  'tv',
  'ufc',
  'uhd',
  'usa',
  'vod',
]);

const ACCENT_MAP: Record<string, string> = {
  acao: 'Ação',
  acoes: 'Ações',
  animacao: 'Animação',
  animacoes: 'Animações',
  atualizacao: 'Atualização',
  atualizacoes: 'Atualizações',
  audio: 'Áudio',
  classico: 'Clássico',
  classicos: 'Clássicos',
  colecao: 'Coleção',
  colecoes: 'Coleções',
  comedia: 'Comédia',
  comedias: 'Comédias',
  culinaria: 'Culinária',
  documentario: 'Documentário',
  documentarios: 'Documentários',
  educacao: 'Educação',
  episodio: 'Episódio',
  episodios: 'Episódios',
  espanhol: 'Espanhol',
  estreno: 'Estreia',
  estreia: 'Estreia',
  estreias: 'Estreias',
  familia: 'Família',
  fantasia: 'Fantasia',
  ficcao: 'Ficção',
  cientifica: 'Científica',
  frances: 'Francês',
  historico: 'Histórico',
  historicos: 'Históricos',
  ingles: 'Inglês',
  japones: 'Japonês',
  lancamento: 'Lançamento',
  lancamentos: 'Lançamentos',
  misterio: 'Mistério',
  misterios: 'Mistérios',
  musica: 'Música',
  musicas: 'Músicas',
  noticia: 'Notícia',
  noticias: 'Notícias',
  paraiso: 'Paraíso',
  policia: 'Polícia',
  portugues: 'Português',
  religiao: 'Religião',
  romantico: 'Romântico',
  romantica: 'Romântica',
  saude: 'Saúde',
  serie: 'Série',
  series: 'Séries',
  temporada: 'Temporada',
  temporadas: 'Temporadas',
};

const PROVIDER_BUCKET_TOKENS = new Set([
  'adicionados',
  'atualizados',
  'canal',
  'canais',
  'catalogo',
  'colecao',
  'colecoes',
  'destaque',
  'destaques',
  'dublado',
  'dublados',
  'estreia',
  'estreias',
  'filme',
  'filmes',
  'lancamento',
  'lancamentos',
  'legendado',
  'legendados',
  'nacional',
  'nacionais',
  'novidade',
  'novidades',
  'populares',
  'recentes',
  'recomendados',
  'serie',
  'series',
  'todos',
  'top',
]);

function stripEmojisAndPipes(value: string): string {
  return value
    .replace(EMOJI_AND_DECOR_REGEX, ' ')
    .replace(/[»«•★☆]+/g, ' ')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/^[\s·\-:/]+|[\s·\-:/]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function foldForCompare(value: string): string {
  return stripEmojisAndPipes(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function formatSingleWord(word: string, index: number): string {
  if (!word) return '';
  if (word === '·') return '·';

  const clean = word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  if (UPPERCASE_TOKENS.has(clean)) {
    return clean.toUpperCase();
  }

  if (index > 0 && LOWERCASE_WORDS.has(clean)) {
    return clean;
  }

  if (ACCENT_MAP[clean]) {
    return ACCENT_MAP[clean];
  }

  // Preserve numeric/mixed tags like 2025, 18+, S01
  if (/^\d/.test(word)) {
    return word.toUpperCase();
  }

  const lower = word.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Normalizes category labels strictly for UI presentation:
 * removes repeated sparkle/provider emojis and improves capitalization/accents
 * without mutating underlying category IDs or filter behavior.
 */
export function formatCategoryLabel(raw?: string): string {
  if (!raw) return '';
  const stripped = stripEmojisAndPipes(raw);
  if (!stripped) return raw.trim();

  const words = stripped.split(' ');
  const formatted = words
    .map((word, idx) => {
      if (word.includes('/')) {
        return word
          .split('/')
          .map((part, subIdx) => formatSingleWord(part, idx === 0 && subIdx === 0 ? 0 : 1))
          .join('/');
      }
      if (word.includes('-')) {
        return word
          .split('-')
          .map((part, subIdx) => formatSingleWord(part, idx === 0 && subIdx === 0 ? 0 : 1))
          .join('-');
      }
      return formatSingleWord(word, idx);
    })
    .filter(Boolean)
    .join(' ');

  return formatted.replace(/^\·\s*|\s*\·$/g, '').trim() || raw.trim();
}

/**
 * Returns a clean genre string for MediaCard only when it represents an actual genre
 * rather than a mirrored provider category or decorative bucket label.
 */
export function getCardCleanGenre(
  item: Pick<MediaItem, 'genres' | 'categoryName'>,
): string | undefined {
  const firstGenre = item.genres[0];
  if (!firstGenre) return undefined;

  const foldedGenre = foldForCompare(firstGenre);
  if (!foldedGenre) return undefined;

  if (item.categoryName && foldedGenre === foldForCompare(item.categoryName)) {
    return undefined;
  }

  // If every meaningful token in the genre is a generic provider bucket word (e.g. "Lancamentos 2025"),
  // omit it from cards so only real genre/year/rating appear.
  const tokens = foldedGenre.split(/[\s·/\-]+/).filter(Boolean);
  if (
    tokens.length > 0 &&
    tokens.every((t) => PROVIDER_BUCKET_TOKENS.has(t) || /^(19|20)\d{2}$/.test(t) || UPPERCASE_TOKENS.has(t))
  ) {
    return undefined;
  }

  return formatCategoryLabel(firstGenre);
}
