// 만든 파일: src/design/tokens.json(NOONCHI 4.0.0)에서 npm run tokens가 만든다. 고칠 때는 원본을 고치고 npm run tokens를 돌린다.
// 트윈 위 표시·SVG·캔버스·3D 계획(VIZ)·3D 장면(scene3d) 색은 여기 값만 쓴다.

export const color = {
  "brand": "#a1143e",
  "brand-strong": "#a1143e",
  "brand-portal": "#a1143e",
  "brand-bright": "#a1143e",
  "on-brand": "#ffffff",
  "cream": "#e8ebec",
  "charcoal": "#2a2627",
  "ink": "#2a2627",
  "ink-2": "#574f50",
  "ink-3": "#645b5b",
  "ink-4": "#b9c0c4",
  "bento-surface": "#ffffff",
  "page": "#ffffff",
  "canvas": "#ffffff",
  "surface": "#ffffff",
  "inset": "#f6f6f6",
  "hover": "#f6f6f6",
  "field": "#f6f6f6",
  "line": "#e4e4e4",
  "line-strong": "#b9c0c4",
  "line-soft": "#e4e4e4",
  "input-line": "#645b5b",
  "ok": "#1b7041",
  "warn": "#835700",
  "error": "#b5350e",
  "on-status": "#ffffff",
  "ok-vivid": "#2e9e5f",
  "warn-vivid": "#e8a33a",
  "error-vivid": "#e0442a",
  "info-vivid": "#2f7fd8",
  "pending": "#b9c0c4",
  "mock": "#7a68c0",
  "ok-tint": "#e8eee6",
  "warn-tint": "#f3ecdf",
  "error-tint": "#f8e8e1",
  "focus-ring": "#a1143e",
  "qr-ink": "#2a2627",
  "qr-bg": "#ffffff",
  "on-scrim": "#ffffff",
  "mask-person": "#d55e00",
  "mask-vessel": "#56b4e9",
  "mask-object": "#f0e442",
  "mask-fixture": "#7b2ff7",
  "twin-casing": "#ffffff",
  "marker-a": "#e8590c",
  "marker-b": "#1c7ed6",
  "marker-a-ink": "#ffffff",
  "marker-b-ink": "#ffffff",
  "scene-bg": "#bdbdbd",
  "scene-cap": "#4e4b48",
  "scene-window": "#d0d1d1",
  "scene-rail": "#e4eaec",
  "scene-light": "#ffffff",
  "scene-shade": "#000000",
  "scene-placeholder": "#bdbdbd",
  "paper": "#ffffff",
  "panel": "#f6f6f6",
  "neutral": "#b9c0c4",
  "pale-neutral": "#e8ebec",
  "tint": "#f4e5ea",
  "mid-tint": "#d698aa",
  "rule": "#dcb4bf",
  "grid": "#e4e4e4"
} as const;

export const rgba = {
  "glass": "rgb(255 255 255 / 0.9)",
  "glass-soft": "rgb(255 255 255 / 0.6)",
  "glass-edge": "rgb(42 38 39 / 0.12)",
  "glass-highlight": "rgb(255 255 255 / 0.5)",
  "glass-phone": "rgb(255 255 255 / 0.94)",
  "scrim": "rgb(42 38 39 / 0.6)",
  "scrim-phone": "rgb(42 38 39 / 0.8)"
} as const;

export const alias = {
  "background": "#ffffff",
  "foreground": "#2a2627",
  "card": "#ffffff",
  "card-foreground": "#2a2627",
  "popover": "#ffffff",
  "popover-foreground": "#2a2627",
  "primary": "#a1143e",
  "primary-foreground": "#ffffff",
  "secondary": "#e8ebec",
  "secondary-foreground": "#2a2627",
  "muted": "#e8ebec",
  "muted-foreground": "#645b5b",
  "destructive": "#b5350e",
  "destructive-foreground": "#ffffff",
  "border": "#e4e4e4",
  "input": "#645b5b",
  "ring": "#a1143e",
  "chart-2": "#1b7041",
  "shade": "#2a2627",
  "twin-edge": "#2a2627",
  "chip": "#ffffff",
  "chip-edge": "#b9c0c4",
  "chip-ink": "#2a2627",
  "chip-accent": "#f4e5ea",
  "chip-accent-edge": "#a1143e",
  "chip-accent-ink": "#a1143e"
} as const;

export const overlayLine = {
  "rule": "트윈·지도·폰 영상 위 선과 표시는 세 겹: 바깥 charcoal, 그 안 흰 테(twin-casing 0.95), 가운데 불투명 심. 불투명도로 상태를 나누지 않는다. 상태는 색·굵기·끝 표시로 나눈다",
  "casing": {
    "color": "#ffffff",
    "opacity": 0.95
  },
  "edge": "#2a2627",
  "px": {
    "casingAdd": 4,
    "edgeAdd": 6,
    "note": "흰 테 폭 = 심 + 4(양쪽 2), 숯색 폭 = 심 + 6(양쪽 1 더)"
  },
  "m3d": {
    "casingAdd": 0.04,
    "edgeAdd": 0.06,
    "y": {
      "edge": 0.028,
      "casing": 0.029,
      "core": 0.03
    },
    "note": "세 장을 아래부터 숯색·흰 테·심 순서로 깐다(depthWrite false, renderOrder 0·1·2)"
  }
} as const;

export const twin = {
  "route": {
    "core": "#a1143e",
    "width": 5,
    "casing": {
      "color": "#ffffff",
      "width": 9,
      "opacity": 0.95
    },
    "edge": {
      "color": "#2a2627",
      "width": 11
    }
  },
  "routeAhead": {
    "core": "#a1143e",
    "width": 3,
    "casing": {
      "color": "#ffffff",
      "width": 7,
      "opacity": 0.95
    },
    "edge": {
      "color": "#2a2627",
      "width": 9
    }
  },
  "routePassed": {
    "core": "#b9c0c4",
    "width": 2,
    "casing": {
      "color": "#ffffff",
      "width": 6,
      "opacity": 0.95
    },
    "edge": {
      "color": "#2a2627",
      "width": 8
    }
  },
  "destination": {
    "ring": "#a1143e",
    "ringWidth": 3,
    "core": "#ffffff",
    "casing": {
      "color": "#ffffff",
      "width": 2
    },
    "edge": {
      "color": "#2a2627",
      "width": 1
    },
    "halo": {
      "color": "#a1143e",
      "opacity": 0.14
    },
    "dot": "#a1143e"
  },
  "cloid": {
    "fill": "#a1143e",
    "casing": {
      "color": "#ffffff",
      "width": 2.5
    },
    "edge": {
      "color": "#2a2627",
      "width": 1
    },
    "heading": "#ffffff",
    "halo": {
      "color": "#a1143e",
      "opacity": 0.16
    },
    "cone": "#a1143e",
    "coneOpacityFrom": 0.38,
    "coneOpacityTo": 0
  },
  "checkedDevice": {
    "bubbleRing": "#a1143e",
    "bubbleRingWidth": 2,
    "plate3d": {
      "color": "#a1143e",
      "opacity": 0.16
    },
    "emissive": 0.12
  },
  "checkDot": {
    "core": "#ffffff",
    "ring": {
      "color": "#2a2627",
      "width": 1
    }
  },
  "roomEdge": {
    "color": "#645b5b",
    "width": 1
  },
  "dimRoom": {
    "color": "#2a2627",
    "opacity": 0.16
  },
  "bubble": {
    "bg": "#ffffff",
    "text": "#2a2627",
    "sub": "#574f50",
    "edge": "#2a2627",
    "arrow": "#ffffff",
    "arrowEdge": "#2a2627",
    "shadow": "shadow-float",
    "numberText": "#ffffff",
    "numberFill": {
      "on": "#1b7041",
      "off": "#645b5b",
      "alert": "#b5350e",
      "unknown": "#835700"
    },
    "numberIcon": {
      "alert": "TriangleAlert",
      "unknown": "CircleHelp"
    },
    "numberSize": {
      "md": 20
    },
    "objectDot": "#a1143e",
    "verb": {
      "확인": "ink-2",
      "바꿈": "ok",
      "실패": "error",
      "지켜봄": "brand"
    }
  },
  "phoneFocus": {
    "ring": {
      "color": "#a1143e",
      "width": 3
    },
    "casing": {
      "color": "#ffffff",
      "width": 2
    },
    "edge": {
      "color": "#2a2627",
      "width": 1
    },
    "labelBg": "rgb(42 38 39 / 0.8)",
    "labelText": "#ffffff",
    "offscreenArrow": "#a1143e",
    "aim": {
      "miss": "#e0442a",
      "hit": "#2e9e5f",
      "estimated": "#e8a33a",
      "hitShape": "가운데 점 채움",
      "estimatedShape": "가운데 점 채움",
      "missShape": "빈 고리"
    }
  },
  "markers": {
    "a": "#e8590c",
    "aInk": "#ffffff",
    "b": "#1c7ed6",
    "bInk": "#ffffff"
  }
} as const;

export const viz = {
  "cone": {
    "ok": "#a1143e",
    "limited": "#b9c0c4",
    "estimated": "#b9c0c4",
    "faceOpacity": 0.22,
    "outline": "원뿔 가장자리 선·바닥 원판 둘레는 세 겹, 심 굵기는 lineCore(m)",
    "lineCore": 0.03,
    "arrowHalfDeg": 5,
    "length": 1.2
  },
  "attention": "#e8a33a",
  "mockTint": "#7a68c0",
  "status": {
    "pending": "#b9c0c4",
    "running": "#a1143e",
    "done": "#2e9e5f",
    "failed": "#e0442a",
    "replan": "#2f7fd8",
    "cancelled": "#645b5b"
  },
  "path": {
    "active": {
      "color": "#a1143e",
      "width": 0.14
    },
    "planned": {
      "color": "#b9c0c4",
      "width": 0.08
    },
    "done": {
      "color": "#2e9e5f",
      "width": 0.05
    },
    "failed": {
      "color": "#e0442a",
      "width": 0.14,
      "endMark": "x"
    },
    "replaced": {
      "color": "#645b5b",
      "width": 0.05
    }
  },
  "highlight": {
    "color": "#a1143e",
    "floorOpacity": 0.16,
    "emissive": 0.12,
    "line": "경계선·바닥 링은 세 겹"
  },
  "minimap": {
    "room": "#f6f6f6",
    "focusRoom": {
      "color": "#a1143e",
      "opacity": 0.3
    },
    "roomEdge": "#645b5b",
    "cloid": "#a1143e",
    "cloidEstimated": "#b9c0c4"
  },
  "mask": {
    "person": "#d55e00",
    "vessel": "#56b4e9",
    "object": "#f0e442",
    "fixture": "#7b2ff7",
    "opacity": 0.45,
    "groups": "person 사람 · vessel 컵·병·그릇 · fixture 가전 설비 · object 그 밖의 물건. 테두리 선은 그리지 않는다"
  },
  "point": {
    "color": "#a1143e",
    "casing": "#ffffff",
    "radiusShare": 0.006,
    "casingShare": 0.003,
    "note": "다시 보기 Vision 영상 위 특징점(영상에서 찾아 따라가는 모서리): 진홍 점에 흰 테. 반지름·테 굵기는 영상 칸 너비에 대한 비"
  },
  "touchPins": {
    "a": "#e8590c",
    "b": "#1c7ed6"
  },
  "talkTail": {
    "fill": "#ffffff",
    "edge": {
      "color": "#2a2627",
      "opacity": 0.12,
      "width": 1
    },
    "note": "메시지 상자 오른쪽 꼬리(마스코트를 가리킴): 판(LiquidGlass opaque surface)과 같은 색으로 칠하고, 바깥 두 변은 판 바깥 선 glass-edge(charcoal 0.12)"
  }
} as const;

export const scene3d = {
  "background": "#bdbdbd",
  "wallCap": "#4e4b48",
  "windowGlass": {
    "color": "#d0d1d1",
    "opacity": 0.88
  },
  "railGlass": {
    "color": "#e4eaec",
    "opacity": 0.22
  },
  "light": "#ffffff",
  "groundShade": "#000000",
  "placeholder": "#bdbdbd"
} as const;

export const font = {
  "sans": "\"Pretendard Variable\", \"Noto Sans KR Variable\", \"Noto Sans KR\", \"Malgun Gothic\", \"Apple SD Gothic Neo\", system-ui, sans-serif",
  "mono": "\"Pretendard Variable\", ui-monospace, \"Cascadia Mono\", Consolas, \"D2Coding\", monospace",
  "canvas": "\"Pretendard Variable\", \"Noto Sans KR Variable\", \"Malgun Gothic\", sans-serif",
  "weights": {
    "thin": 600,
    "extralight": 600,
    "light": 600,
    "normal": 600,
    "medium": 600,
    "semibold": 600,
    "bold": 700,
    "brand": 800,
    "extrabold": 800
  }
} as const;

export type ColorToken = keyof typeof color;
