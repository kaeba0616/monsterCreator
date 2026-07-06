# 작업 삭제 기능 설계

날짜: 2026-07-07 · 상태: 승인됨 (사용자 확인 완료)

## 목적

Monster Factory 웹 UI에서 종료된 작업(완료/실패)을 삭제해 목록을 정리할 수 있게 한다.

## 정책

- **종료 상태(`done`/`failed`)만 삭제 가능.** 진행 중 작업은 서버가 409로 거부한다
  (Claude 세션이 처리 중인 작업 디렉토리가 사라지는 충돌을 원천 차단).
- 삭제는 `jobs/<id>` 디렉토리 전체를 제거하며 복구 불가.
- 확인 UX는 버튼 2단계: 첫 클릭 → "정말 삭제?" 로 전환, 재클릭 → 실행, 3초 무응답 시 복귀.

## 변경 사항

### bridge/jobs.ts
- `deleteJob(id)` 추가: id가 `j_` 접두사 + `basename(id) === id`가 아니면 거부.
  작업이 없으면 `'not_found'`, 종료 상태가 아니면 `'active'`, 성공 시 `'deleted'` 반환.
  `rm(dir, { recursive: true, force: true })` 사용.

### bridge/api.ts
- `DELETE /api/jobs/:id` 라우트: `deleted` → 204, `not_found` → 404, `active` → 409.
- 삭제 성공 시 SSE `job-deleted` 이벤트(`{ id }`) 브로드캐스트
  (기존 `job` 이벤트는 upsert 전용이라 제거를 전달할 수 없음).

### web/src
- `api.ts`: `deleteJob(id)` — `fetch(DELETE)`, 204는 본문 없음이므로 `expectOk` 대신 상태 코드만 검사.
- `hooks.ts` `useJobs`: `job-deleted` 리스너 추가 — 해당 id를 상태에서 제거.
- `JobCard.tsx`: `done`/`failed` 카드에만 삭제 버튼. 2단계 확인, `stopPropagation`으로
  카드 클릭(상세 열기)과 분리. 삭제 실패 시 카드에 짧은 에러 문구.
- `App.tsx`: 수정 불필요 — 선택된 작업이 목록에서 사라지면 상세 모달은 기존 로직으로 자동 닫힘.

## 테스트

- `bridge/tests/jobs.test.ts`: deleteJob 정상 삭제 / 진행 중 거부 / 없는 작업 / 잘못된 id.
- `bridge/tests/api.test.ts`: DELETE 204 + 목록에서 제거 / 409 / 404.
- 브라우저 E2E: 임시 작업 업로드 → done 처리 → UI에서 2단계 삭제 → 카드 소멸 확인.
