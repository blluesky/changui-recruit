// 구글 서버와 통신합니다. 실패해도 항상 {ok:false, error} 로 돌려줍니다.
function api(fn, args) {
  if (!SERVER_URL) return Promise.resolve({ ok: false, error: '홈페이지를 준비하고 있습니다. 곧 공고를 올리겠습니다.' });
  // text/plain 으로 보내야 구글 서버가 다른 주소의 요청을 받습니다.
  return fetch(SERVER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ fn: fn, args: args })
  }).then(function (r) { return r.json(); }).catch(function () {
    return { ok: false, error: '연결에 실패했습니다. 잠시 뒤 다시 시도해 주세요.' };
  });
}
