# Monster Factory — 이미지 → 픽셀 몬스터 변환 웹사이트 설계

날짜: 2026-07-06
상태: 설계 확정 (사용자 승인)

## 개요

이미지(몬스터 그림)를 업로드하면 마인크래프트풍 픽셀 3D 몬스터 모델과 애니메이션 영상을 자동 생성해주는 개인용 웹 도구.

핵심 아이디어: 변환의 "두뇌"(이미지 분석 → 큐브 설계 → 텍스처 판단)는 **실행 중인 Claude Code 세션**이 담당하고, 웹사이트는 [Claude Code channels](https://code.claude.com/docs/ko/channels) 기능으로 세션에 작업을 푸시한다. 별도 API 비용 없이 구독 세션과 기존에 검증된 Blockbench MCP 파이프라인을 그대로 재사용한다.

## 결정 사항 요약

| 항목 | 결정 |
|---|---|
| 사용 대상 | 개인용 (인증·과금·큐 없음) |
| 변환 두뇌 | Claude Code 세션 (channels로 이벤트 푸시) |
| 아키텍처 | 웹앱 분리형: React 프론트 + Bun 채널 브리지 |
| UI 형태 | 하이브리드: 작업보드 + 카드별 수정 요청 채팅 |
| 기본 결과물 | glTF(3D 미리보기) + 투명 WebM + GIF + .bbmodel + 썸네일 |
| 기본 애니메이션 | idle 1종. 추가 모션(공격 등)은 카드 채팅으로 요청 |
| 상태 관리 | 파일 기반 (`jobs/<ID>/job.json`이 원천). 채널 reply는 대화 메시지 전용 |

## 아키텍처

```
┌─────────────────┐  REST + SSE   ┌──────────────────┐  채널 프로토콜  ┌────────────────┐
│  web/ (React)   │ ←───────────→ │ bridge/ (Bun)    │ ←────────────→ │ Claude Code    │
│  Vite, 5173     │               │ API 서버, 5174   │                │ 세션           │
│  작업보드+뷰어  │               │ + 채널 플러그인  │                │  │ MCP (4000)  │
└─────────────────┘               └──────┬───────────┘                │  ▼             │
                                         │ 읽기/감시                  │ Blockbench     │
                                  ┌──────▼───────────┐   파일 쓰기    │ (데스크톱)     │
                                  │ jobs/ (파일저장) │ ←──────────────└────────────────┘
                                  └──────────────────┘
```

### 실행 전제 조건
1. Blockbench 데스크톱 실행 + MCP 플러그인 (포트 4000)
2. `claude --channels <bridge> --dangerously-load-development-channels` 로 시작한 세션 (channels는 연구 미리보기, v2.1.80+, Bun 필요)
3. `web/`에서 `bun run dev` (Vite)

하나라도 꺼져 있으면 작업은 "대기(queued)"에 머물고, UI 상태등이 원인을 표시한다.

### 데이터 흐름

**신규 생성:**
1. 브라우저: 이미지 업로드 → `POST /api/jobs`
2. 브리지: `jobs/<ID>/input.png` 저장, `job.json` 생성(status: queued), 채널 이벤트 푸시("새 작업 <ID>, 이미지 경로 ...")
3. 세션: 이미지 분석 → Blockbench MCP로 모델링~렌더 진행. 단계마다 `job.json` status/progress 직접 갱신
4. 브리지: `fs.watch`로 변경 감지 → SSE로 브라우저에 브로드캐스트
5. 완료: 산출물이 `jobs/<ID>/`에 놓이고 status: done → 카드에 3D 뷰어 + 영상 + 다운로드 표시

**수정 요청:**
1. 카드 채팅에서 "공격 모션 추가해줘" → `POST /api/jobs/:id/chat`
2. 브리지: 작업 ID + 메시지 + 해당 .bbmodel 경로를 채널 이벤트로 푸시
3. 세션: 기존 모델을 Blockbench에 로드 → 작업 → 산출물 추가 + `job.json` 갱신 + 채널 reply로 답변
4. 브리지: reply를 해당 작업 chat 로그에 추가 → SSE

## 컴포넌트 상세

### bridge/ — Bun 채널 플러그인 + API 서버

채널 플러그인 규격(channels-reference)에 맞춘 Bun + TypeScript 단일 서버.

**채널 책임:**
- 이벤트 푸시 2종: `새 작업`(ID + 이미지 경로 + 기본 지시), `수정 요청`(ID + 메시지 + bbmodel 경로)
- 세션 reply 수신 → 해당 작업의 chat 로그에 추가
- 세션 재연결 시 queued 상태 작업 재푸시

**API (포트 5174):**

| 엔드포인트 | 역할 |
|---|---|
| `POST /api/jobs` | 이미지 업로드 → 작업 생성 + 채널 이벤트 푸시 |
| `GET /api/jobs` | 작업 목록 (보드용) |
| `GET /api/jobs/:id` | 작업 상세 |
| `POST /api/jobs/:id/chat` | 수정 요청 → 채널 이벤트 푸시 |
| `POST /api/jobs/:id/retry` | 실패 작업 이벤트 재푸시 |
| `GET /api/jobs/:id/files/*` | 산출물 서빙 |
| `GET /api/events` | SSE — job.json 변경 실시간 브로드캐스트 |
| `GET /api/status` | 세션·Blockbench 연결 상태 |

**job.json 스키마:**
```json
{
  "id": "j_20260706_001",
  "name": "슬라임",
  "status": "rendering",
  "progress": "idle 애니메이션 렌더링 중 (3/4)",
  "error": null,
  "createdAt": "2026-07-06T12:00:00+09:00",
  "updatedAt": "2026-07-06T12:03:00+09:00",
  "animations": ["idle"],
  "outputs": {
    "thumbnail": "thumb.png",
    "gltf": "model.gltf",
    "bbmodel": "model.bbmodel",
    "videos": [{ "anim": "idle", "webm": "idle.webm", "gif": "idle.gif" }]
  },
  "chat": [
    { "role": "user", "text": "공격 모션 추가해줘", "at": "..." },
    { "role": "claude", "text": "돌진형 공격으로 만들게요...", "at": "..." }
  ]
}
```

status 값: `queued | analyzing | modeling | texturing | animating | rendering | done | failed`

### 세션 파이프라인 — `.claude/skills/monster-factory/SKILL.md`

채널 이벤트 수신 시 세션이 따르는 표준 절차. 이번 세션(슬라임 제작)에서 검증한 노하우를 전부 문서화해 어떤 세션이든 같은 품질로 처리하게 한다.

1. **분석**: 이미지 열람 → 큐브 설계도(6~20큐브) + 3톤 팔레트 작성 (models/slime-blueprint.md 형식)
2. **모델링**: Blockbench MCP(포트 4000)로 프로젝트 생성 → 큐브 배치. **본 계층 규칙: 부속(날개·꼬리 등)은 반드시 body 그룹의 자식으로** (몸 이동이 부속에 전파되도록)
3. **텍스처**: per-face UV 배치 → PIL로 64×64 픽셀 텍스처 생성 (`tools/gentex.py` 패턴). per-texture UV 크기(uv_width/uv_height=64) 확인 필수
4. **애니메이션**: idle 기본 1종 (스쿼시&스트레치 + 부속 움직임)
5. **익스포트**: .bbmodel + glTF(애니메이션 포함) → `jobs/<ID>/`
6. **렌더**: `tools/render.py` → 투명 WebM(vp9/yuva420p) + 투명 GIF + 썸네일 PNG
7. 각 단계 진입 시 `job.json` status/progress 갱신. 실패 시 status: failed + error 기록

**복구 절차 포함**: MCP 세션 만료(404) 시 재초기화, 텍스처 UV 불일치 시 Canvas.updateAllUVs(), 애니메이션 선택 오류 시 명시적 select() 등.

**tools/ 승격**: scratchpad의 bb.py(MCP 호출 헬퍼), gentex.py(텍스처 생성), renderall.py(영상 렌더)를 인자화해 `tools/`로 이동 — 재사용 자산화.

### web/ — Vite + React + TypeScript 프론트엔드

스타일: Tailwind CSS, 다크 테마 + 픽셀 감성 포인트.

**① 작업보드 (메인):**
- 상단: 연결 상태등(세션 ●, Blockbench ●) + 이미지 업로드 드롭존
- 작업 카드 그리드:
  - 진행 중: 원본 썸네일 + 단계 프로그레스 바 + progress 문구
  - 완료: 렌더 썸네일 + 이름 + 애니메이션 뱃지
  - 실패: 에러 요약 + 재시도 버튼

**② 카드 상세:**
- **3D 뷰어**: three.js GLTFLoader, 텍스처 `NearestFilter`(픽셀 보존), OrbitControls, 애니메이션 선택 + AnimationMixer 재생
- **영상 & 다운로드**: 투명 WebM(체커보드 배경) + GIF, 다운로드 버튼(.bbmodel/.gltf/영상)
- **채팅 패널**: 수정 요청 스레드, 실시간 답변 표시

**실시간**: SSE 훅 하나로 보드·상세 모두 갱신. 상태 원천이 파일이므로 새로고침해도 유지.

## 에러 처리

- **세션/Blockbench 꺼짐**: 업로드는 성공, 작업은 queued 유지. 상태등이 원인 표시. 세션 재연결 시 브리지가 queued 작업 재푸시
- **파이프라인 실패**: 스킬의 복구 절차 시도 → 실패 시 status: failed + 원인 기록. UI 재시도 버튼 = 이벤트 재푸시
- **멈춤 감지**: 상태 갱신 10분 없으면 UI에 "지연됨" 표시 (자동 조치 없음 — 개인 도구, 과설계 방지)

## 테스트

- **브리지**: `bun test` — 작업 생성/조회, job.json 파싱, SSE 브로드캐스트
- **E2E 기준 케이스**: refs/slime.jpg 업로드 → 완료까지 전체 파이프라인 통과가 완성 기준
- **프론트**: 수동 확인 위주

## 폴더 구조

```
sub-torder/
├── web/         # Vite + React 프론트엔드
├── bridge/      # Bun 채널 플러그인 + API 서버
├── tools/       # bb.py, gentex.py, render.py (승격된 스크립트)
├── jobs/        # 작업 데이터 (gitignore)
├── docs/superpowers/specs/           # 설계 문서
├── .claude/skills/monster-factory/   # 세션 작업 지침 스킬
└── models/ textures/ exports/ refs/  # 기존 자산
```

## 범위 제외 (YAGNI)

- 인증, 과금, 다중 사용자, 작업 큐 시스템
- 헤드리스 렌더러 (Blockbench 데스크톱 의존 유지)
- 자동 멈춤 복구, 모바일 대응
- 공개 배포 (추후 필요 시 별도 설계)
