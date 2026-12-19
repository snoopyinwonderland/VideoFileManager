import path from 'node:path';

const RATING_RE = /\s(S{1,6})$/;
const IMAGE_EXT_RE = /\.(?:jpe?g)$/i;

export function safeBaseName(filename) {
  const decoded = String(filename || '');
  const base = path.basename(decoded);
  if (base !== decoded || !IMAGE_EXT_RE.test(base)) {
    throw new Error('올바른 JPG 파일명이 아닙니다.');
  }
  return base;
}

export function getRating(filename) {
  const parsed = parseName(filename);
  return parsed.rating;
}

export function parseName(filename) {
  const ext = path.extname(filename);
  const stem = filename.slice(0, -ext.length);
  const ratingMatch = stem.match(RATING_RE);
  const rating = ratingMatch ? ratingMatch[1] : '';
  const cleanStem = ratingMatch ? stem.slice(0, -ratingMatch[0].length) : stem;
  const numberMatch = cleanStem.match(/_(\d+)$/);
  const number = numberMatch ? Number(numberMatch[1]) : null;

  return {
    filename,
    stem,
    cleanStem,
    ext,
    rating,
    number,
  };
}

export function withRating(filename, rating) {
  if (rating && !/^S{1,6}$/.test(rating)) {
    throw new Error('지원하지 않는 등급입니다.');
  }

  const parsed = parseName(filename);
  return `${parsed.cleanStem}${rating ? ` ${rating}` : ''}${parsed.ext}`;
}

export function frameFilename({ sourceBase, prefixCapture, frameNumber, estimatedTotal }) {
  const width = Math.max(4, String(Math.max(frameNumber, estimatedTotal || 0)).length);
  const number = String(frameNumber).padStart(width, '0');
  const prefix = prefixCapture ? 'capture_' : '';
  return `${prefix}${sourceBase}_${number}.jpg`;
}

export function isImageFile(filename) {
  return IMAGE_EXT_RE.test(filename);
}

export function generatedFrameRegex(sourceBase) {
  const escaped = escapeRegExp(sourceBase);
  return new RegExp(`^(?:capture_)?${escaped}_\\d+(?:\\sS{1,6})?\\.jpe?g$`, 'i');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
