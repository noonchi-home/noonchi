# 사진 키워드 워커

`worker.py`는 앱에서 0.2초 간격으로 받은 JPEG에 YOLOE-26l-seg와 TrackTrack, RTMW, Gaze-LLE를 적용합니다. 같은 YOLOE를 추적 없이 한 번 더 실행해 추적 결과에서 빠진 상자를 보완합니다. 물건 이름과 잡기, 키워드 시작은 두 장을 확인합니다. 시선은 한 장, 다른 키워드는 두 장이 빠지면 끝냅니다. 첫 프레임부터 2초마다 최근 10초의 시작과 끝, 진행 중인 줄을 앱 판정기에 보냅니다.

모델 및 규칙의 출처는 박석준의 [NOONCHI 간격 실험](https://github.com/noonchi-home/experiment/tree/1ba5f8a5ee8ccd5deb1b8629c4e6d9adb5b947e2/seokjun/2026-12-08_photo-judge-interval-aws) `pilot/`입니다. `worker.py`, `geometry.py`, `stream.py`가 앱 연결과 스트리밍을 담당합니다. 높이 변화 시작은 처음 문턱을 넘은 사진에 확정하고, 뒤에 도착할 사진이 같은 움직임 구간을 이을 수 있는 동안 끝을 기다립니다.

## 설치

Python 3.11 가상 환경에 GPU와 CUDA 버전에 맞는 `torch`, `torchvision`을 먼저 설치합니다. 다음은 CUDA 환경의 명령입니다. 자세한 모델과 서버 설정은 [옮기기 안내](https://github.com/noonchi-home/experiment/blob/1ba5f8a5ee8ccd5deb1b8629c4e6d9adb5b947e2/seokjun/2026-12-08_photo-judge-interval-aws/porting-guide-2026-12-10.md)를 따릅니다.

```sh
python -m pip install -r services/photo-keywords/requirements.txt
python -m pip uninstall -y onnxruntime
python -m pip install --force-reinstall --no-deps onnxruntime-gpu
python services/photo-keywords/worker.py --prepare-models
```

앱의 `PHOTO_KEYWORDS_PYTHON`에 가상 환경의 Python 실행 파일을 지정합니다. `PHOTO_KEYWORDS_DEVICE`의 기본값은 `cuda`입니다. CPU 추론을 확인할 때는 `cpu`와 CPU용 PyTorch, ONNX Runtime을 사용합니다. `PHOTO_KEYWORDS_MODEL_DIR`에 다운로드할 캐시 폴더를 지정할 수 있습니다. 기본 경로는 `~/.cache/noonchi/photo-keywords`이며, `XDG_CACHE_HOME`을 설정하면 그 아래에 둡니다. `PHOTO_KEYWORDS_YOLO_WEIGHTS`로 `yoloe-26l-seg.pt`, `PHOTO_KEYWORDS_RTMW_MODEL`로 RTMW 다운로드 URL 또는 로컬 ONNX, `PHOTO_KEYWORDS_GAZE_REPO`로 Gaze-LLE 저장소 참조나 로컬 체크아웃 경로를 지정할 수 있습니다. 기본 모델 가중치는 첫 로드에 내려받습니다.

## 입력과 출력

표준 입력의 JSON 한 줄마다 표준 출력에 응답 한 줄을 씁니다. `jpeg_base64`, `at_ms`, `session`이 필요합니다. `at_ms`는 재생 시작점 기준 밀리초 또는 라이브 촬영 시각이며, `epoch_ms`에는 실제 촬영 시각을 넣어 판정 글의 시계를 맞춥니다. `offset_minutes`는 촬영 시각의 UTC 오프셋입니다. `room`은 사람의 방, `tv_on`은 거실 TV의 전원입니다. 같은 세션에서 방이나 TV를 생략하면 마지막 값을 사용합니다. 변경 시각을 알면 `room_at_ms`와 `tv_at_ms`를 `at_ms`와 같은 기준으로 넣습니다. 변경 시각은 사진보다 늦을 수 없습니다.

응답은 입력 `at_ms`와 `text`를 포함합니다. 판정 시각에는 입력 `at_ms`와 같은 기준의 `judgment_ms`도 포함합니다. 판정 시각 사이에는 `text`가 `null`입니다. 2초 경계보다 늦은 사진은 해당 판정에 포함하지 않습니다. 세션을 바꾸거나 재생을 되감으면 모델 추적과 규칙 이력을 초기화합니다.

`camera`의 `center`는 트윈의 `[x, y, 높이]`입니다. 3×3 `axes`의 열은 카메라 오른쪽, 아래, 앞 방향입니다. 각 열의 길이는 깊이 1단위가 몇 m인지 나타냅니다. `intrinsic`은 픽셀 좌표의 3×3 내부 파라미터이며, 행렬의 기준 이미지가 JPEG와 다른 크기라면 `size: [width, height]`를 포함합니다. `depth`는 같은 시야의 행 우선 2차원 배열입니다. 깊이가 없으면 손의 3D 위치가 필요한 옮김과 높이 변화, 몸통 위치가 필요한 걷기 판정을 건너뜁니다.

녹화 재생용 카메라·깊이 파일은 `PHOTO_KEYWORDS_GEOMETRY_DIR/<clip의 확장자를 뺀 이름>/`에 둡니다. 실험과 같은 `twin_pose.npz`, `camera_path.json`, 선택적으로 `depth.npz`를 두고 요청에 `clip`을 넣으면 `at_ms`로 해당 프레임을 찾습니다. 파일이 준비된 클립에는 파일의 보정을 우선 적용합니다.

## CPU 검증

`numpy`, `opencv-python-headless`, `pillow`를 설치한 환경에서 `python -m unittest discover -s services/photo-keywords/tests -v`를 실행합니다. `worker.py --replay-raw`는 저장된 실험의 사진 인식 결과를 요청의 `raw` 필드에서 읽습니다. 같은 판정 경로를 실행하고 각 프레임에서 확정한 규칙 사건을 `events`에 함께 돌려줍니다. 재생 끝에 같은 `session`과 영상 종료 시각 `at_ms`, `finish: true`를 보내면 진행 중인 높이 변화의 끝을 확정합니다.

배치 실험은 영상 전체로 높이 변화 구간을 결정한 뒤, 마지막 변화 검출 다음 사진에 끝을 알았다고 기록합니다. 실시간 워커는 다음 사진 한 장이 문턱을 넘지 않아도 그 뒤 사진의 비교 구간이 진행 중인 변화와 겹칠 수 있어, 이어질 수 있는 동안 끝을 미룹니다. 0.2초 고정 간격에서는 겹침이 끝나는 사진까지 최대 0.6초가 더 듭니다. 재생 비교에서 높이 줄의 `t`와 `known`을 각각 확인하는 이유입니다.
