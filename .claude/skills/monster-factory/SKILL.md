---
name: monster-factory
description: monster-factory 채널 이벤트(<channel source="monster-factory">) 수신 시 — 이미지→픽셀 몬스터 생성 및 수정 작업 처리 절차
---

# Monster Factory 파이프라인

전제: Blockbench 데스크톱 + MCP 플러그인(:4000) 실행 중. 도구: `tools/bb.py`(call 헬퍼, 세션 자동관리), `tools/render.py`.

## job.json 갱신 규칙

각 단계 **진입 시** `jobs/<job_id>/job.json`의 `status`/`progress`를 갱신한다(Edit 도구 또는 python). 실패 시 `status: "failed"` + `error`에 원인을 기록하고 중단한다. `updatedAt`도 함께 갱신(ISO 8601).

## kind="new_job" 처리 절차

1. **분석** (`status: "analyzing"`): 입력 이미지를 Read로 열람 → 큐브 설계도를 `jobs/<id>/blueprint.md`로 작성. 형식은 `models/slime-blueprint.md` 참조. 규칙: 큐브 6~20개, 부위당 3톤 팔레트, 텍스처 64×64, 정면은 북(-z).
2. **모델링** (`status: "modeling"`): `create_project`(Generic/free) → `create_texture`(64×64, 임시) → `place_cube`(**texture 인자 필수**, 없으면 "No texture found" 에러) → 그룹 구성.
   **본 계층 규칙(중요)**: `root > body(몸통 큐브 전부) > 부속 그룹(날개·꼬리·팔 등)`. 부속은 반드시 body의 **자식**이어야 몸의 이동/스케일 키프레임이 전파된다. 재배치: `eval_js("Group.all.find(g=>g.name==='wing_left').addTo(Group.all.find(g=>g.name==='body'))")`.
   UV 해상도 확인: `Project.texture_width/height = 64`, per-texture UV면 `texture.uv_width = texture.uv_height = 64` 설정 후 `Canvas.updateAllUVs(); Canvas.updateAll()`.
3. **텍스처** (`status: "texturing"`): risky_eval로 큐브별 per-face UV 좌표 배치 → PIL 스크립트로 64×64 텍스처 생성(패턴: `tools/examples/gentex_slime.py` — 3톤, 윤곽선 없음, noise 디더링, 평면 부속은 투명 실루엣) → data URL로 `create_texture` 교체 적용.
4. **애니메이션** (`status: "animating"`): idle 1종 (2초 루프, 스쿼시&스트레치 + 부속 회전). 생성 후 이름 정리 필수: 자동으로 `animation.` 접두사가 붙으므로 `eval_js('Animation.all.forEach(a=>a.name=a.name.replace("animation.",""))')`. job.json `animations: ["idle"]` 갱신.
5. **익스포트**: `export_model` codec `"project"` → `jobs/<id>/model.bbmodel`. glTF: `export_model` codec `"gltf"` → `jobs/<id>/model.gltf` (codec 목록은 `list_export_formats`로 확인; gltf codec이 없으면 `eval_js("Codecs.gltf.export()")` 경로 사용). job.json `outputs.bbmodel`/`outputs.gltf` 갱신.
6. **렌더** (`status: "rendering"`): 카메라는 모델 크기에 맞게 — 기준: 슬라임(높이 12)에서 `position [-24,16,-32], target [0,5,-1]`. 큰 모델이면 비례해 물러난다.

   ```bash
   python3 tools/render.py --out jobs/<id> --spec '[{"name":"idle","len":2.0,"cam":{"position":[-24,16,-32],"target":[0,5,-1]}}]'
   ```

   렌더 후 프레임이 잘렸는지 thumb.png를 열어 확인(잘렸으면 카메라 후퇴 후 재실행). job.json `outputs.videos: [{"anim":"idle","webm":"idle.webm","gif":"idle.gif"}]`, `outputs.thumbnail: "thumb.png"` 갱신.
7. **완료**: `status: "done"`, `progress: "완료"`.

## kind="chat" 처리 절차 (수정 요청)

1. Blockbench에 해당 프로젝트가 열려 있지 않으면 로드: `eval_js('Codecs.project.load(JSON.parse(...), {path: "..."})')` 대신 간단하게 — `call("risky_eval", {"code": "Blockbench.read(['<abs path to model.bbmodel>'], {}, f => loadModelFile(f))"})`. 로드 확인: `eval_js("Project.name")`.
2. 요청 수행 (애니메이션 추가, 모델 수정 등). 새 애니메이션은 이름 규칙(접두사 제거) 동일 적용, job.json `animations`에 추가.
3. 변경이 모델에 미치면 bbmodel/glTF 재익스포트, 새·변경 애니메이션은 render.py로 렌더해 `outputs.videos`에 추가.
4. **reply 도구로 답변** (`mcp__monster-factory__reply`, job_id 전달): 무엇을 어떻게 만들었는지 1~3문장.

## 함정 모음 (이전 세션 검증)

- `risky_eval` 인자 키는 `code` (`expression` 아님)
- `place_cube`는 texture 파라미터 없으면 실패 — 항상 텍스처 먼저 생성
- 모델이 산산조각/투명으로 보이면 UV 해상도 불일치 — 위 2번의 UV 확인 절차 수행
- 애니메이션 선택: `Animation.all.find(a=>a.name==='idle').select()` (자동 선택에 의존하지 말 것)
- MCP HTTP 404 = 세션 만료 — `tools/bb.py`가 자동 재초기화하므로 그냥 재시도
- 렌더에서 점프 애니메이션이 뷰포트를 벗어나면 카메라 position을 뒤로·위로
