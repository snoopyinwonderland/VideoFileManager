const TOKEN_SPLIT_RE = /[,\n]+/;

export function parseExcludeRules({ exactText = '', patternText = '' } = {}) {
  const errors = [];
  const exact = new Set();
  const residues = new Set();

  parseTokens(exactText, {
    kind: 'exact',
    label: '정확한 제외 번호',
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
    target: exact,
    errors,
  });

  parseTokens(patternText, {
    kind: 'pattern',
    label: '반복 제외 패턴',
    min: 0,
    max: 99,
    target: residues,
    errors,
  });

  if (residues.size === 100) {
    errors.push('반복 제외 패턴으로 00부터 99까지를 모두 제외할 수 없습니다. 사용할 파일명 번호가 하나 이상 필요합니다.');
  }

  return { exact, residues, errors };
}

export function countExcluded(total, rules) {
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }

  const cappedTotal = Math.floor(total);
  if (cappedTotal <= 2_000_000) {
    let count = 0;
    for (let index = 1; index <= cappedTotal; index += 1) {
      if (isExcluded(index, rules)) count += 1;
    }
    return count;
  }

  let count = 0;
  for (const value of rules.exact) {
    if (value >= 1 && value <= cappedTotal) count += 1;
  }

  for (const residue of rules.residues) {
    const first = residue === 0 ? 100 : residue;
    if (first > cappedTotal) continue;
    let residueCount = Math.floor((cappedTotal - first) / 100) + 1;
    for (const value of rules.exact) {
      if (value >= 1 && value <= cappedTotal && value % 100 === residue) {
        residueCount -= 1;
      }
    }
    count += Math.max(0, residueCount);
  }

  return count;
}

export function isExcluded(frameNumber, rules) {
  return rules.exact.has(frameNumber) || rules.residues.has(frameNumber % 100);
}

export function serializeRules(rules) {
  return {
    exact: Array.from(rules.exact).sort((a, b) => a - b),
    residues: Array.from(rules.residues).sort((a, b) => a - b),
    errors: rules.errors,
  };
}

function parseTokens(text, options) {
  const tokens = String(text || '')
    .split(TOKEN_SPLIT_RE)
    .map((token) => token.trim())
    .filter(Boolean);

  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    const singleMatch = token.match(/^\d+$/);

    if (!rangeMatch && !singleMatch) {
      options.errors.push(`${options.label}: "${token}" 형식을 확인하세요.`);
      continue;
    }

    const start = Number(rangeMatch ? rangeMatch[1] : token);
    const end = Number(rangeMatch ? rangeMatch[2] : token);

    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      options.errors.push(`${options.label}: "${token}"은 숫자로 해석할 수 없습니다.`);
      continue;
    }

    if (start > end) {
      options.errors.push(`${options.label}: "${token}" 범위의 시작이 끝보다 큽니다.`);
      continue;
    }

    if (start < options.min || end > options.max) {
      const rangeLabel =
        options.kind === 'pattern' ? '00부터 99까지' : '0001 이상의 번호';
      options.errors.push(`${options.label}: "${token}"은 ${rangeLabel}만 사용할 수 있습니다.`);
      continue;
    }

    for (let value = start; value <= end; value += 1) {
      options.target.add(value);
    }
  }
}
