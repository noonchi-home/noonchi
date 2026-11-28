// 폰 뒤로가기 차례: 열린 하위 화면마다 「앞 화면으로」를 쌓고, 뒤로가기는 가장 나중에 열린 화면 하나만 앞으로 보낸다.
// 쌓인 화면이 없으면(맨 위 화면) 처리하지 않아 Android 기본 동작이다. React Native에 닿지 않는 순수 모듈이다(ConnectedUi.tsx useBackStep이 잇는다).
export interface BackStack {
  /** 하위 화면이 열림: 뒤로가기에 부를 함수를 쌓고, 닫을 때 부를 함수를 돌려준다(두 번 불러도 된다). */
  push(run: () => void): () => void;
  /** 뒤로가기: 가장 나중에 쌓인 것을 부르고 true, 없으면 false. */
  handle(): boolean;
  size(): number;
}

export function backStack(): BackStack {
  const steps: { run: () => void }[] = [];
  return {
    push(run) {
      const step = { run };
      steps.push(step);
      return () => {
        const at = steps.indexOf(step);
        if (at >= 0) steps.splice(at, 1);
      };
    },
    handle() {
      const top = steps.at(-1);
      if (!top) return false;
      top.run();
      return true;
    },
    size: () => steps.length,
  };
}
