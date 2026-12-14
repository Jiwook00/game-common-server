# GCS Sans

첫 화면(`web/index.html`)에 쓰는 글꼴이다. [Pretendard](https://github.com/orioncactus/pretendard) 1.3.9의 `PretendardVariable.ttf`에서 페이지에 나오는 글자와 ASCII만 남긴 가변 글꼴(굵기 45~920)이다. 외부 CDN 없이 같은 출처에서 내보낸다.

Pretendard는 SIL Open Font License 1.1이고 "Pretendard"가 예약 글꼴 이름이다. 글자를 줄인 것도 수정이라, 글꼴 안의 이름을 `GCS Sans`로 바꿨다. 원본 저작권과 라이선스는 [`LICENSE.txt`](LICENSE.txt)에 있다.

페이지 문구를 바꿔 새 한글이 생기면 다시 만든다. 없는 글자는 시스템 글꼴로 보인다.

```sh
pip install fonttools brotli
{ cat web/index.html web/assets/*.js; printf '이름 없음'; } > text.txt  # 서버가 주는 고정 문구도 넣는다
pyftsubset PretendardVariable.ttf --text-file=text.txt \
  --unicodes="U+0020-007E,U+00A0,U+00B7,U+2014,U+2026,U+2190-2193" \
  --layout-features='*' --flavor=woff2 --output-file=web/assets/fonts/gcs-sans.woff2
# 그다음 name 테이블의 "Pretendard"를 "GCS Sans"로 바꾼다(fontTools의 TTFont["name"])
```
