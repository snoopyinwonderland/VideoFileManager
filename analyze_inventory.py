"""Read-only filename census. Source videos are never opened or changed."""
import collections
import json
import pathlib
import re
from datetime import datetime, timezone, timedelta

BASE = pathlib.Path(__file__).resolve().parent
inventory = json.loads((BASE / 'file_inventory.json').read_text(encoding='utf-8-sig'))
roots = json.loads((BASE / 'archive_roots.json').read_text(encoding='utf-8'))
as_of = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
videos = [r.copy() for r in inventory if r['extension'].lower() in {'.ts', '. ts', '.tts', '.mp4', '.mkv', '.mpg', '.mpeg', '.m2ts'}]
labels = collections.Counter()
for row in videos:
    stem = pathlib.Path(row['name']).stem
    match = re.match(r'^(.*?)_(\d{8})_(\d{3,4})(?!\d)(.*)$', stem)
    row['channel'] = match[1] if match else ''
    row['date'] = match[2] if match else ''
    row['label'] = match[4].strip(' ._-') if match else stem
    row['numbered'] = bool(re.search(r'(?<!\d)\d{4}(?!\d)', row['label']))
    row['label'] = re.sub(r'(?<!\d)\d{4}(?!\d)', ' ', row['label'])
    row['label'] = ' '.join(row['label'].strip(' ._-').split())
    row['tokens'] = set(re.findall(r'[가-힣]+', row['label']))
    row['tiny'] = row['bytes'] == 940
    labels[row['label']] += 1

# Literal filename labels only. These are not claims about a person's full identity.
non_people = set('푸바오 늑구 청주 아일릿 벚꽃 판다 동행 빙하 지중해 봄꽃 기자 월식 포켓몬 어린이날 어버이날 휴게소 아무르 동감 암각문 강아지 마약 떡볶이집 장난감 참새 철원 황도 헝가리 발레리나 마지막'.split())
candidates = {label for label in labels if re.fullmatch(r'[가-힣]{1,4}', label)} - non_people
candidates.update('나나 소연 김가현 아영 현지 이소연 해린 유원 지원 유경 은지 안나 임대호 유빈 한초임 강보람 석희 승현 하영 새벽'.split())
people = []
for person in candidates:
    matches = [r for r in videos if person in r['tokens']]
    if not matches:
        continue
    people.append({
        'name': person, 'files': len(matches),
        'by_root': [sum(r['root'] == root for r in matches) for root in roots],
        'tiny_940_bytes': sum(r['tiny'] for r in matches),
        'numbered_files': sum(r['numbered'] for r in matches),
        'single_name_files': sum(r['label'] == person for r in matches),
        'channels': dict(collections.Counter(r['channel'] or '(방송명 미확인)' for r in matches)),
        'examples': [r['path'] for r in matches[:3]],
    })
people.sort(key=lambda p: (-p['files'], p['name']))
for r in videos:
    r['people'] = sorted(r['tokens'] & candidates)
    del r['tokens']
unknown = [r for r in videos if not r['people']]
duplicates = {name: count for name, count in collections.Counter(r['name'] for r in videos).items() if count > 1}
summary = {
    'as_of': as_of, 'roots': roots, 'all_files': len(inventory),
    'video_files_including_extension_typos': len(videos),
    'image_files': sum(r['extension'].lower() == '.jpg' for r in inventory),
    'video_files_by_root': {root: sum(r['root'] == root for r in videos) for root in roots},
    'tiny_940_bytes': sum(r['tiny'] for r in videos),
    'people_label_candidates': len(people),
    'files_with_people_label': len(videos) - len(unknown),
    'files_without_people_label': len(unknown),
    'files_without_suffix': labels[''],
    'duplicate_filenames': duplicates,
    'people': people,
    'all_labels': dict(labels.most_common()),
}
assert sum(summary['video_files_by_root'].values()) == len(videos)
assert all(sum(p['by_root']) == p['files'] for p in people)
assert summary['files_with_people_label'] + len(unknown) == len(videos)
assert len({r['path'] for r in inventory}) == len(inventory)
(BASE / 'person_counts.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
(BASE / 'video_classification.json').write_text(json.dumps(videos, ensure_ascii=False, indent=2), encoding='utf-8')

lines = [
    f'TV 편집 영상 파일명 전수 조사 | {as_of}', '',
    f'범위: 지정된 {len(roots)}개 Edited 폴더 및 모든 하위 폴더. 원본 파일 수정 없음.',
    '단위: 디스크에 존재하는 영상 파일 수. 방송 횟수 또는 재생 시간 아님.',
    '여러 인물이 적힌 파일은 해당 이름별로 1개씩 집계하므로 인물별 합은 전체 파일 수와 다름.',
    '인물은 파일명 표기 기준 후보이며 영상 속 실제 출연 여부는 검사하지 않음.',
    '동명이인이나 가현/김가현 같은 약칭·성명은 병합하지 않음.',
    '연속 번호는 제거하고 한글 이름 토큰이 정확히 일치할 때 집계함.',
    '940바이트 파일도 보유 수에 포함하되 별도 표시. 재생 가능 여부는 미검증.',
    'TS, TTS, MP4, MKV, MPG, MPEG, M2TS와 확장자 . ts는 영상 후보에 포함. JPG는 영상 수에서 제외.',
    '동일 파일명도 저장 경로가 다르면 각각 집계. 내용 중복 여부는 미검증.', '',
    f"전체 파일: {len(inventory):,} / 영상 후보: {len(videos):,} / JPG: {summary['image_files']:,}",
    f"940바이트 파일: {summary['tiny_940_bytes']:,}",
    f"인물명 후보: {len(people):,} / 인물명 매칭 영상: {summary['files_with_people_label']:,}",
    f"인물명 미분류 영상(프로그램·주제 포함): {len(unknown):,} / 설명 없는 영상: {labels['']:,}", '',
    '폴더별 영상 수:',
    *[f"  {root}: {summary['video_files_by_root'][root]:,}" for root in roots], '',
    '인물명 후보별 전체 집계 (복수 인물 및 설명이 붙은 파일 포함)',
    '순위\t이름\t전체\t'+'\t'.join(root[0] for root in roots)+'\t940바이트\t번호붙은파일\t이름만있는파일',
]
for i, p in enumerate(people, 1):
    lines.append('\t'.join(map(str, [i,p['name'],p['files'],*p['by_root'],p['tiny_940_bytes'],p['numbered_files'],p['single_name_files']])))
lines += ['', '이름별 방송명과 파일 예시:']
for p in people:
    lines += [f"{p['name']} ({p['files']:,}개) | " + ', '.join(f'{c} {n}' for c,n in p['channels'].items()), *['  '+e for e in p['examples']]]
lines += ['', '파일명 전체 분류표 (인물·주제·프로그램 모두 보존)', '수량\t번호를 제거한 파일명 설명']
lines += [f'{count}\t{label or "(설명 없음)"}' for label,count in labels.most_common()]
lines += ['', '인물명 미분류 영상 전체 목록:', *[r['path'] for r in unknown]]
(BASE / '편집영상_인물별_전체집계.txt').write_text('\n'.join(lines), encoding='utf-8-sig')
print(json.dumps({k:v for k,v in summary.items() if k not in {'people','all_labels','duplicate_filenames'}}, ensure_ascii=False, indent=2))
print('DUPLICATE FILENAME GROUPS',len(duplicates))
print('TOP 35')
for p in people[:35]:
    print(p['name'], p['files'], p['by_root'], 'tiny',p['tiny_940_bytes'])
print('USER NAMES')
for p in people:
    if p['name'] in '나나 소연 김가현 아영 현지 이소연 해린 유원 지원'.split():
        print(p['name'], p['files'], p['by_root'], 'tiny', p['tiny_940_bytes'])
