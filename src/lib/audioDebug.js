// ==========================================================
// audioDebug.js
// 【仮】音が突然鳴らなくなる原因を調べるための記録（原因がわかったら消す）
//
// 【何を記録するか】
//   ・音を鳴らす仕組み（AudioContext）を作った・閉じた
//   ・仕組みの状態が変わった（running：動いている／suspended：一時停止／interrupted：中断（iPad だけ）／closed：閉じた）
//   ・音を鳴らそうとしたときに、仕組みが動いていなかった（そのときの状態）
//   ・再開（resume）を頼んだ・うまくいった・失敗した
//   ・画面が隠れた・表示された（アプリの切り替え・画面ロックなど）
//   （2026/12/01 追加）
//   ・音を鳴らしたこと（種類・状態・仕組みの中の時計）。同じ種類は1秒に1回まで
//   ・鳴らした0.5秒後に、仕組みの中の時計が進んでいるか（止まっていたら、状態が running でも音は出ない）
//   ・iPad の音の設定（navigator.audioSession の type と state）。マイクの開始・停止の前後と、変わったとき
//   ・ページを開いたこと（読み込み直し・アプリの開き直しの区切りがわかるように）
//   （2026/12/14 追加）
//   ・「鳴らした」の記録に、サンプルレート・出力の遅れ・音の設定の種類（audioSession.type）も入れた
//   ・音の設定を切り替えたこと（audio.js の setAudioSessionType が、前→後を記録する）
//
// 【使い方】
//   ・AudioContext を作ったら watchAudioContext(仕組み, "再生") のように呼ぶ
//   ・音を鳴らしたら logPlay(仕組み, "再生", "お手本の音") のように呼ぶ
//   ・iPad の音の設定を残したいところで logAudioSession("マイク", "始める前") のように呼ぶ
//   ・ほかに残したいことがあれば logAudio("再生", "文") で残す
//   ・画面には AudioDebug.svelte が、今の状態と記録の一覧を出す
//
// 記録は新しいものから AUDIO_LOG_MAX 件だけ残す。
// （2026/12/01 変更）記録は端末に保存するので、読み込み直しやアプリを閉じても消えない
// ==========================================================

// 残しておく記録の数（端末に保存して前の分も残すようにしたので、40件から増やした）
const AUDIO_LOG_MAX = 150;

// 記録を端末に保存するときの名前（localStorage のキー）
const STORAGE_KEY = "audioDebugLog";

// 同じ種類の「鳴らした」記録を残す間隔（ミリ秒）。メトロノームなどで記録があふれないようにする
const PLAY_LOG_INTERVAL_MS = 1000;

// 鳴らしてから、仕組みの中の時計をもう一度見るまでの時間（ミリ秒）
const CLOCK_CHECK_DELAY_MS = 500;

// 時計が「進んでいる」とみなす、進んだ量の下限（秒）。0.5秒待って0.1秒も進んでいなければ「止まっている」とする
const CLOCK_MIN_ADVANCE = 0.1;

// 記録の一覧（新しいものが前）：[{ time: "12/01 18:51:03", label: "再生", text: "running → interrupted" }, ...]
let entries = loadEntries();

// 見張っている仕組みの一覧（名前 → AudioContext）。今の状態を画面に出すため
const contexts = new Map();

// 記録が増えたときに知らせる相手（画面の部品）の一覧
const listeners = new Set();

// 種類ごとに、最後に「鳴らした」を記録した時刻（ミリ秒）：{ "お手本の音": 1733030000000, ... }
const lastPlayLogTime = {};

// ----------------------------------------------------------
// 関数：loadEntries
// 端末に保存してある記録を読み出す（前に開いていたときの記録）
// 保存がない・読めないとき・サーバーで動いているときは、空の一覧を返す
// ----------------------------------------------------------
function loadEntries() {
  if (typeof localStorage === "undefined") return [];
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

// ----------------------------------------------------------
// 関数：saveEntries
// 記録の一覧を端末に保存する（保存できなくても、アプリは止めない）
// ----------------------------------------------------------
function saveEntries() {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 保存できない端末・設定のときは、その回の記録は画面の中だけに残す
  }
}

// ----------------------------------------------------------
// 関数：nowText
// 今の日時を「月/日 時:分:秒」の文字にする（例："12/01 18:51:03"）
// （2026/12/01 変更）記録が日をまたいで残るようになったので、月日も入れた
// ----------------------------------------------------------
function nowText() {
  const now = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `${two(now.getMonth() + 1)}/${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
}

// ----------------------------------------------------------
// 関数：notify
// 記録が増えた・状態が変わったことを、画面の部品に知らせる
// ----------------------------------------------------------
function notify() {
  listeners.forEach((listener) => listener());
}

// ----------------------------------------------------------
// 関数：logAudio
// 記録を1つ残す（端末にも保存する）
//   label … どの仕組みのことか（"再生"・"マイク"・"画面" など）
//   text  … 残す文
// ----------------------------------------------------------
export function logAudio(label, text) {
  entries = [{ time: nowText(), label: label, text: text }, ...entries].slice(0, AUDIO_LOG_MAX);
  saveEntries();
  // 開発中にパソコンで見るときのために、コンソールにも出す
  console.log(`[音の記録] ${label}：${text}`);
  notify();
}

// ----------------------------------------------------------
// 関数：clearAudioLog
// 記録をすべて消す（端末に保存した分も消す）（2026/12/01 追加）
// ----------------------------------------------------------
export function clearAudioLog() {
  entries = [];
  saveEntries();
  notify();
}

// ----------------------------------------------------------
// 関数：watchAudioContext
// 音を鳴らす仕組み（AudioContext）を見張り始める
// 状態が変わるたびに「前の状態 → 新しい状態」を記録する
//   context … 見張る AudioContext
//   label   … 画面に出す名前（"再生"・"マイク" など）
// ----------------------------------------------------------
export function watchAudioContext(context, label) {
  contexts.set(label, context);
  let last = context.state;
  logAudio(label, `作った（状態：${last}）`);
  context.addEventListener("statechange", () => {
    // 同じ名前で新しい仕組みに入れ替わったあとの、古い仕組みの知らせは記録しない
    if (contexts.get(label) !== context) return;
    // 作った直後など、状態が変わっていない知らせは記録しない
    if (context.state === last) return;
    logAudio(label, `${last} → ${context.state}`);
    last = context.state;
  });
}

// ----------------------------------------------------------
// 関数：logResume
// 再開（resume）を頼んだことと、その結果を記録する
//   context … 再開を頼んだ AudioContext
//   label   … 名前
//   promise … context.resume() が返した Promise
// ----------------------------------------------------------
export function logResume(context, label, promise) {
  logAudio(label, `再開を頼んだ（状態：${context.state}）`);
  promise.then(() => logAudio(label, `再開の結果：成功（状態：${context.state}）`)).catch((error) => logAudio(label, `再開の結果：失敗（${error?.name ?? error}）`));
}

// ----------------------------------------------------------
// 関数：logPlayWhileStopped
// 音を鳴らそうとしたときに、仕組みが動いていなければ記録する（動いていれば何もしない）
//   context … 鳴らすのに使う AudioContext
//   label   … 名前
// ----------------------------------------------------------
export function logPlayWhileStopped(context, label) {
  if (context.state !== "running") logAudio(label, `鳴らそうとしたが、動いていない（状態：${context.state}）`);
}

// ----------------------------------------------------------
// 関数：logPlay（2026/12/01 追加）
// 音を鳴らしたことを記録し、0.5秒後に仕組みの中の時計が進んでいるかも記録する
// 同じ種類は1秒に1回まで（メトロノームなどで記録があふれないように）
//   context … 鳴らすのに使った AudioContext
//   label   … 名前（"再生" など）
//   kind    … 鳴らした音の種類（"お手本の音"・"合図"・"メトロノーム"・"重音"・"テスト音" など）
// ----------------------------------------------------------
export function logPlay(context, label, kind) {
  // 同じ種類を1秒以内に記録していたら、今回は記録しない
  const nowMs = Date.now();
  if (lastPlayLogTime[kind] !== undefined && nowMs - lastPlayLogTime[kind] < PLAY_LOG_INTERVAL_MS) return;
  lastPlayLogTime[kind] = nowMs;

  // 鳴らした時点の、仕組みの中の時計（秒）
  const startClock = context.currentTime;

  // （2026/12/14 追加）音が出ないとき、出口の様子も調べられるように残す
  //   サンプルレート・出力の遅れ（outputLatency。取れない端末は「なし」）・音の設定の種類（audioSession.type）
  const latency = typeof context.outputLatency === "number" ? context.outputLatency.toFixed(3) : "なし";
  const sessionType = typeof navigator !== "undefined" && navigator.audioSession ? navigator.audioSession.type : "なし";
  logAudio(label, `鳴らした：${kind}（状態：${context.state}・時計 ${startClock.toFixed(2)}秒・${context.sampleRate}Hz・出力の遅れ ${latency}・音の設定 ${sessionType}）`);

  // 0.5秒後に時計をもう一度見て、進んだ量を記録する
  setTimeout(() => {
    const advance = context.currentTime - startClock;
    const result = advance >= CLOCK_MIN_ADVANCE ? "進んでいる" : "止まっている";
    logAudio(label, `時計：${result}（0.5秒で +${advance.toFixed(2)}秒・状態：${context.state}）`);
  }, CLOCK_CHECK_DELAY_MS);
}

// ----------------------------------------------------------
// 関数：audioSessionText（2026/12/01 追加）
// iPad の音の設定（navigator.audioSession）を文字にする
// audioSession は iPad・iPhone の Safari（17以降）にだけある。ないときは「なし」と返す
//   type  … auto（おまかせ）／playback（再生用）／play-and-record（再生と録音）など
//   state … active（使っている）／inactive（使っていない）／interrupted（中断された）
// ----------------------------------------------------------
function audioSessionText() {
  if (typeof navigator === "undefined" || !navigator.audioSession) return "audioSession なし";
  return `type：${navigator.audioSession.type}・state：${navigator.audioSession.state}`;
}

// ----------------------------------------------------------
// 関数：logAudioSession（2026/12/01 追加）
// iPad の音の設定を記録する（マイクの開始・停止の前後で呼ぶ）
//   label … 名前（"マイク" など）
//   when  … いつのことか（"始める前"・"止めたあと" など）
// ----------------------------------------------------------
export function logAudioSession(label, when) {
  logAudio(label, `音の設定（${when}）：${audioSessionText()}`);
}

// ----------------------------------------------------------
// 関数：audioStates
// 見張っている仕組みの、今の状態の一覧を返す（画面に出す用）
// 閉じた仕組み（マイクを止めたあとの "マイク" など）は、もう使っていないので出さない
// 戻り値：[{ label: "再生", state: "running" }, ...]
// ----------------------------------------------------------
export function audioStates() {
  return [...contexts.entries()].filter(([, context]) => context.state !== "closed").map(([label, context]) => ({ label: label, state: context.state }));
}

// ----------------------------------------------------------
// 関数：audioLog
// 記録の一覧を返す（新しいものが前）
// ----------------------------------------------------------
export function audioLog() {
  return entries;
}

// ----------------------------------------------------------
// 関数：subscribeAudioLog
// 記録が増えた・状態が変わったときに呼んでほしい関数を登録する
//   listener … 呼んでほしい関数
// 戻り値：登録をやめる関数
// ----------------------------------------------------------
export function subscribeAudioLog(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ----------------------------------------------------------
// ブラウザの中で動いているときだけ行うこと（サーバーで動くときは document がない）
// ----------------------------------------------------------
if (typeof document !== "undefined") {
  // ページを開いたことを記録する（読み込み直し・アプリの開き直しの区切りになる）（2026/12/01 追加）
  logAudio("画面", `ページを開いた（音の設定：${audioSessionText()}）`);

  // 画面が隠れた・表示されたことも記録する（アプリの切り替え・画面ロックのあとに止まるかを見るため）
  document.addEventListener("visibilitychange", () => {
    logAudio("画面", document.visibilityState === "visible" ? "表示された" : "隠れた");
    notify();
  });

  // iPad の音の設定が変わったときも記録する（中断された・使わなくなった など）（2026/12/01 追加）
  if (navigator.audioSession) {
    navigator.audioSession.addEventListener("statechange", () => {
      logAudio("音の設定", `変わった：${audioSessionText()}`);
    });
  }
}
