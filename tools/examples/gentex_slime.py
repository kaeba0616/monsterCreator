#!/usr/bin/env python3
"""64x64 픽셀 텍스처 생성 패턴 (슬라임 검증본).

새 몬스터마다 이 구조를 복사해 팔레트·UV 좌표·부위를 바꿔 쓴다:
- 부위당 3톤 (기본/그림자/하이라이트), 윤곽선 없음
- noise()로 단조로움 제거, 평면 부속(날개)은 투명 배경에 실루엣만
사용: python3 gentex_slime.py <출력.png>
"""
import sys
from PIL import Image

BASE   = (142, 99, 184, 255)
SHADOW = (107, 71, 155, 255)
DEEP   = (74, 46, 115, 255)
HILITE = (201, 168, 232, 255)
EYE    = (43, 20, 69, 255)
FANG   = (255, 255, 255, 255)
BLUSH  = (201, 127, 184, 255)
WING   = (122, 79, 168, 255)
CLEAR  = (0, 0, 0, 0)

img = Image.new("RGBA", (64, 64), CLEAR)
px = img.load()

def rect(x1, y1, x2, y2, c):
    for y in range(y1, y2):
        for x in range(x1, x2):
            px[x, y] = c

def noise(x1, y1, x2, y2, c, mod=11):
    for y in range(y1, y2):
        for x in range(x1, x2):
            if (x * 7 + y * 13) % mod == 0:
                px[x, y] = c

# ---- body_bottom sides: N(0,0) S(12,0) E(24,0) W(36,0), 12x6 each ----
for ox in (0, 12, 24, 36):
    rect(ox, 0, ox + 12, 5, BASE)
    rect(ox, 5, ox + 12, 6, SHADOW)
    noise(ox, 1, ox + 12, 5, SHADOW, 17)
# 얼굴 (북면): 눈/입/송곳니/볼터치
for p in [(2, 0), (3, 0), (3, 1), (4, 1), (4, 2)]: px[p[0], p[1]] = EYE
for p in [(9, 0), (8, 0), (8, 1), (7, 1), (7, 2)]: px[p[0], p[1]] = EYE
rect(5, 3, 7, 5, EYE)
px[6, 3] = FANG
px[0, 2] = BLUSH; px[1, 2] = BLUSH; px[10, 2] = BLUSH; px[11, 2] = BLUSH

rect(0, 6, 12, 18, BASE)     # body_bottom up
rect(12, 6, 24, 18, DEEP)    # body_bottom down

# ---- ears ----
rect(24, 6, 27, 9, BASE); px[24, 6] = SHADOW; px[26, 6] = SHADOW
rect(30, 6, 32, 9, SHADOW)
rect(32, 6, 34, 9, SHADOW)
rect(34, 6, 37, 8, HILITE)

# ---- body_top sides ----
for ox in (0, 10, 20, 30):
    rect(ox, 18, ox + 10, 21, BASE)
    noise(ox, 18, ox + 10, 21, SHADOW, 19)
    noise(ox, 18, ox + 10, 19, HILITE, 7)

# ---- body_top up: 광택 덩어리 ----
rect(0, 21, 10, 31, BASE)
noise(0, 21, 10, 31, SHADOW, 23)
rect(2, 23, 7, 26, HILITE)
rect(3, 22, 6, 23, HILITE)
rect(3, 26, 6, 27, HILITE)
rect(10, 21, 20, 31, SHADOW)  # down

# ---- wings: 투명 배경에 실루엣 ----
def wing(ox, oy, flip):
    pat = ["..WWW", "WWWWW", "W.W.W", "W...W"]
    for y, row in enumerate(pat):
        for x, ch in enumerate(row):
            if ch == "W":
                xx = (4 - x) if flip else x
                px[ox + xx, oy + y] = WING
    tip = ox + (4 if flip else 0)
    px[tip, oy + 3] = DEEP
    px[tip, oy + 2] = DEEP

wing(40, 18, False)
wing(50, 18, True)

img.save(sys.argv[1] if len(sys.argv) > 1 else "slime_skin.png")
print("texture written")
