# 헤드리스 워커 모델 설계 (MCP 브리지 제거)

날짜: 2026-07-08 · 상태: 승인됨 (완전 대체 + skip-permissions)

## 배경 / 동기

기존: `bridge/channel.ts`가 MCP stdio 서버로 대화형 Claude 세션에 붙어, jobs를
감시하고 채널 알림을 세션에 보내 세션이 작업을 수행. 문제:
- 코드 변경 시 세션(=MCP 자식 프로세스) 재시작 필요 — 대화 리셋으론 안 됨
- 세션/재연결이 꼬이면 브리지가 중복 spawn → 알림 2번
- 세션이 바쁘면 new_job 알림 유실 → 작업 stuck

## 새 구조 (완전 대체)

- **`bridge/daemon.ts`** — 상시 실행 일반 프로세스(MCP 아님):
  1. HTTP API(5174) 실행 — 기존 `api.ts`의 `startServer` 재사용
  2. jobs 감시(`watchJobs`) + 5초 폴링 백스톱으로 `scanPending` 호출
  3. new_job / 미전달 chat 발견 시 **헤드리스 워커 spawn**, **직렬 처리(동시성 1)**
     — Blockbench 단일 인스턴스 제약
  4. spawn 시 dispatchedAt/delivered 표시. 워커가 크래시해 queued로 남으면
     기존 90초 재디스패치 백스톱이 재시도
- **워커** = `claude -p "<지시>" --dangerously-skip-permissions`, cwd=repo:
  - Blockbench MCP(:4000)는 ~/.claude.json 프로젝트 스코프에서 자동 로드
  - `.claude/skills/monster-factory/SKILL.md` 절차를 따라 파이프라인 수행 후 종료
  - 로그는 `jobs/<id>/worker.log`
- **제거**: `.mcp.json`의 monster-factory 항목(→ 브리지 재귀 spawn 방지),
  `reply` MCP 도구 의존(워커가 job.json chat에 직접 기록)

## 컷오버 순서

1. daemon.ts 작성
2. `.mcp.json`에서 monster-factory 제거
3. 실행 중인 channel.ts 브리지 전부 종료(churn 중단 + 5174 해제)
4. `bun bridge/daemon.ts` 백그라운드 기동
5. 테스트 이미지 업로드 → 워커 자동 spawn → 완료까지 E2E 검증

## 트레이드오프 / 미결

- 작업마다 풀 헤드리스 세션(토큰 비용) — 수용됨
- 직렬 처리 1개씩 — Blockbench 제약, 워크로드에 충분
- 워커 무한 재시도 방지(최대 N회)는 후속 과제로 남김
- 데몬 상시화(systemd 등록)는 후속

## 검증

E2E: 실제 이미지 업로드 → 데몬이 워커 spawn → job.json이 done + 산출물 생성.
채팅 수정도 동일 방식으로 워커 spawn 확인.
