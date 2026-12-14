"""김포교육지원청·강화교육지원청 구인 게시판을 읽어 docs/data/jobs.json 으로 저장합니다."""
import json
import re
import sys
import time
from urllib.parse import urlencode
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
from bs4 import BeautifulSoup

KST = timezone(timedelta(hours=9))
OUT = Path(__file__).resolve().parents[2] / "jobs" / "data" / "jobs.json"
PAGES = 5  # 기관별로 읽을 페이지 수 (한 페이지 10건)
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; edu-jobs-board/1.0)"}

GIMPO_LIST = "https://www.gpoe.kr/gpoe/na/ntt/selectNttList.do?mi=9406&bbsId=5218"
GIMPO_VIEW = "https://www.gpoe.kr/gpoe/na/ntt/selectNttInfo.do?mi=9406&bbsId=5218&nttSn={}"
GANGHWA_LIST = "https://ganghwa.ice.go.kr/open/recruiting.asp"


def clean(text):
    return re.sub(r"\s+", " ", text or "").strip()


def cell_value(td):
    """모바일용 <em class="mTit">라벨</em> 을 뺀 칸 내용."""
    for em in td.select("em.mTit"):
        em.decompose()
    return clean(td.get_text(" "))


def crawl_gimpo():
    items = []
    for page in range(1, PAGES + 1):
        r = requests.get(GIMPO_LIST, params={"currPage": page}, headers=HEADERS, timeout=30)
        r.raise_for_status()
        soup = BeautifulSoup(r.text, "html.parser")
        for tr in soup.select("tbody tr"):
            a = tr.select_one("a.nttInfoBtn[data-id]")
            tds = tr.find_all("td", recursive=False)
            if not a or len(tds) < 6:
                continue
            for s in a.select(".sr-only"):
                s.decompose()
            title = clean(a.get_text(" "))
            org = ""
            m = re.match(r"^\[([^\]]+)\]\s*(.*)$", title)
            if m:
                org = m.group(1)
            items.append({
                "id": "gimpo-" + a["data-id"],
                "office": "김포",
                "no": clean(tds[0].get_text()),
                "title": title,
                "org": org,
                "type": cell_value(tds[4]),
                "posted": cell_value(tds[2]).replace(".", "-"),
                "deadline": "",
                "url": GIMPO_VIEW.format(a["data-id"]),
            })
    return items


def ganghwa_search_url(raw_title):
    """강화 게시판 제목 검색 주소. 원래 띄어쓰기를 그대로 써야 검색되며, 검색어는 20자까지입니다."""
    # 대괄호·%·_ 는 게시판 검색에서 특수문자로 처리돼 검색이 안 되므로, 이들이 없는 가장 긴 부분을 씁니다.
    part = max(re.split(r"[\[\]%_]", raw_title), key=lambda x: len(x.strip())).strip()
    word = "".join(c for c in part if c.encode("cp949", "ignore"))[:20]
    return GANGHWA_LIST + "?" + urlencode({"ptype": "list", "sfield": "제목", "sword": word}, encoding="cp949")


def crawl_ganghwa():
    items = []
    for page in range(1, PAGES + 1):
        r = requests.get(GANGHWA_LIST, params={"ptype": "list", "page": page}, headers=HEADERS, timeout=30)
        r.raise_for_status()
        html = r.content.decode("cp949", errors="replace")
        soup = BeautifulSoup(html, "html.parser")
        if page == 1 and not soup.select("table.board"):
            snippet = clean(soup.get_text(" "))[:150]
            raise RuntimeError(f"게시판 표가 없음 (HTTP {r.status_code}, {r.url}): {snippet}")
        for tr in soup.select("table.board tr"):
            tds = tr.find_all("td", recursive=False)
            a = tr.select_one("a[href*=act_view]")
            if not a or len(tds) < 6:
                continue
            m = re.search(r"act_view\('[^']*','(\d+)'", a["href"])
            if not m:
                continue
            for s in a.select("span.new"):
                s.decompose()
            posted = clean(tds[4].get_text())  # 26.12.11
            pm = re.match(r"^(\d{2})\.(\d{2})\.(\d{2})$", posted)
            if pm:
                posted = f"20{pm.group(1)}-{pm.group(2)}-{pm.group(3)}"
            items.append({
                "id": "ganghwa-" + m.group(1),
                "office": "강화",
                "no": clean(tds[0].get_text()),
                "title": clean(a.get_text(" ")),
                "org": clean(tds[2].get_text()),
                "type": "",
                "posted": posted,
                "deadline": clean(tds[3].get_text()),
                # 강화 게시판은 글 주소로 바로 열 수 없어, 제목으로 검색한 목록(보통 그 글 하나)으로 연결합니다.
                "url": ganghwa_search_url(a.get_text()),
            })
    return items


def main():
    old = {}
    if OUT.exists():
        try:
            prev = json.loads(OUT.read_text(encoding="utf-8"))
            prev_items = prev.get("items", [])
            old = {it["id"]: it for it in prev_items}
            prev_status = prev.get("status", {})
        except (ValueError, KeyError):
            prev_status, prev_items = {}, []
    else:
        prev_status, prev_items = {}, []

    now = datetime.now(KST).isoformat(timespec="seconds")
    items, status = [], {}
    for name, fn in (("김포", crawl_gimpo), ("강화", crawl_ganghwa)):
        try:
            got = []
            for attempt in range(3):  # 일시적인 오류에 대비해 최대 3번 시도
                try:
                    got = fn()
                    if got:
                        break
                    err = RuntimeError("게시글을 하나도 찾지 못했습니다 (페이지 구조 변경 가능)")
                except Exception as e:
                    err = e
                print(f"[{name}] {attempt + 1}번째 시도 실패: {err}", file=sys.stderr)
                time.sleep(5)
            if not got:
                raise err
            status[name] = {"ok": True, "count": len(got), "checked": now}
            items += got
        except Exception as e:  # 한 기관이 실패해도 다른 기관과 이전 자료는 유지
            print(f"[{name}] 실패: {e}", file=sys.stderr)
            status[name] = {"ok": False, "error": str(e)[:200], "checked": now,
                            "last_ok": prev_status.get(name, {}).get("checked") if prev_status.get(name, {}).get("ok") else prev_status.get(name, {}).get("last_ok")}
            items += [it for it in old.values() if it["office"] == name]

    for it in items:
        it["first_seen"] = old.get(it["id"], {}).get("first_seen", now)

    items.sort(key=lambda it: (it["posted"], it["first_seen"], it["id"]), reverse=True)
    # 공고 목록이나 수집 성공 여부가 바뀔 때만 파일을 고쳐, 쓸데없는 커밋을 만들지 않습니다.
    def signature(its, st):
        return json.dumps([[{k: v for k, v in it.items() if k != "first_seen"} for it in its],
                           {k: v.get("ok") for k, v in st.items()}], ensure_ascii=False, sort_keys=True)
    if old and signature(items, status) == signature(prev_items, prev_status):
        print(f"변경 없음: {len(items)}건")
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"updated": now, "status": status, "items": items},
                              ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"저장: {len(items)}건 · {status}")
    if not any(s["ok"] for s in status.values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
