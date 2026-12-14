// 【仮】音が突然鳴らなくなる原因を調べるための記録（原因がわかったら消す）
import { watchAudioContext, logResume, logPlayWhileStopped, logPlay, logAudio } from "./audioDebug.js"; // 【仮】2026/12/01：鳴らしたことと時計の進み（logPlay）も記録する／2026/12/02：作り直した記録（logAudio）

// ===== 音を鳴らすための設定値 =====

// 音の大きさ（0〜1）。大きすぎると音が割れるので、ひかえめにしておく
const VOLUME = 0.2;

// 音の出はじめに、音量を 0 から上げていく時間（秒）
// いきなり鳴らすと「プツッ」という雑音が出るので、短い時間をかけて上げる
const ATTACK_TIME = 0.03;

// 音の終わりに、音量を 0 まで下げていく時間（秒）
const RELEASE_TIME = 0.1;

// 鳴っている音を途中で止めるときに、音量を 0 まで下げる時間（秒）
const QUICK_STOP_TIME = 0.03;

// 高い倍音をどこから弱めるか（Hz）。小さくするほど、やわらかい（こもった）音になる
const FILTER_FREQUENCY = 2500;

// 合図の音の大きさ（0〜1）。練習の邪魔にならないように、お手本の音より小さくする
const CHIME_VOLUME = 0.3;

// 合図の音1つぶんの長さ（秒）
const CHIME_NOTE_SECONDS = 0.12;

// ===== 「状態は running なのに時計が止まる」ときの自動修復の設定値（2026/12/02 追加） =====
// 音を鳴らしてから、時計が進んだかを確かめるまでの時間（ミリ秒）
const VERIFY_DELAY_MS = 400;

// 確かめるとき、この秒数も時計が進んでいなければ「止まっている」とみなす
// （健全なら 0.4秒で 0.3秒ほど進む。端末の音の立ち上がりの遅れを考えて、かなり低めにしてある）
const VERIFY_MIN_ADVANCE = 0.05;

// 時計の確認をする間隔の下限（ミリ秒）。メトロノームのように何度も鳴らすときに、確認があふれないようにする
const VERIFY_INTERVAL_MS = 1000;

// 作った直後の仕組みは、音が出はじめるまで時計が進まないことがあるので、確認しない時間（ミリ秒）
const NEW_CONTEXT_GRACE_MS = 1500;

// 作り直しをしたあと、次の作り直しまで空ける時間（ミリ秒）。直らない端末で作り直しをくり返さないための歯止め
const REBUILD_MIN_INTERVAL_MS = 3000;

// ===== 音を鳴らすための部品 =====

// AudioContext：ブラウザで音を扱うための土台になる部品
// 最初に音を鳴らすときに1回だけ作り、そのあとは同じものを使い回す
let audioContext = null;

// 今鳴っている音の部品（鳴っていないときは null）
// 次の音を鳴らす前に、前の音を止めるために覚えておく
let currentOscillator = null;
let currentGain = null;

// 音の時計のずれ（秒）。仕組みを作り直すと時計が 0 からやり直しになるので、
// 「作り直す前の時計の続き」として見せるために足す値。
// getAudioTime が返す時刻には足し、scheduleClick が受け取る時刻からは引く。
// こうすると、メトロノームなどが「何秒に鳴らす」と覚えている時刻が、作り直しのあとも使える
let clockOffset = 0;

// 今の仕組みを作った時刻（Date.now() のミリ秒）。作った直後は時計の確認をしないために使う
let contextCreatedAt = 0;

// 最後に時計の確認を始めた時刻・最後に作り直した時刻（Date.now() のミリ秒）
let lastVerifyAt = 0;
let lastRebuildAt = 0;

/**
 * 音を扱う土台（AudioContext）を用意する関数
 * まだ作っていなければ作り、止まっていれば動かす。
 * ブラウザの決まりで、ボタンを押すなどの操作をきっかけにしないと音を出せないので、
 * この関数は、ボタンを押したときの処理の中から呼ぶこと。
 * @returns {AudioContext} 音を扱う土台
 */
function getAudioContext() {
  // まだ作っていないときだけ作る
  if (audioContext === null) {
    audioContext = new AudioContext();
    contextCreatedAt = Date.now();
    watchAudioContext(audioContext, "再生"); // 【仮】状態の変化を記録する
  }

  // 【仮】動いていなければ記録する
  logPlayWhileStopped(audioContext, "再生");

  // ブラウザが土台を一時停止していることがあるので、そのときは動かす
  if (audioContext.state === "suspended") {
    logResume(audioContext, "再生", audioContext.resume()); // 【仮】再開を頼んだことと結果を記録する（頼み方は今までと同じ）
  }

  return audioContext;
}

/**
 * 音を扱う土台（AudioContext）を作り直す関数（2026/12/02 追加）
 * 「状態は running なのに、中の時計が止まっていて音が出ない」ときの直し方。
 * この状態では resume() を呼んでも直らないので、古い土台を閉じて新しく作る。
 * 時計は 0 からやり直しになるので、clockOffset で「前の時計の続き」に見せる。
 * 今鳴っている音（stopTone の対象）は、古い土台といっしょに消えるので忘れる。
 * @param {string} reason - 記録に残す理由の文
 * @returns {AudioContext} 新しく作った土台
 */
function rebuildAudioContext(reason) {
  const old = audioContext;

  // 作り直す前の時計（ずれも含めた「見かけの時刻」）。新しい時計をここから続けて見せる
  const oldTime = old.currentTime + clockOffset;

  // 鳴っていた音は古い土台のものなので、もう止められない。忘れる
  currentOscillator = null;
  currentGain = null;

  // 古い土台を閉じる（固まっていると失敗することもあるが、作り直しは続ける）
  try {
    old.close();
  } catch {
    // 閉じられなくても、使うのをやめるだけにする
  }

  // 新しい土台を作る。ボタンを押した処理の中なら、そのまま動きはじめる
  audioContext = new AudioContext();
  contextCreatedAt = Date.now();
  lastRebuildAt = contextCreatedAt;
  clockOffset = oldTime - audioContext.currentTime;
  watchAudioContext(audioContext, "再生"); // 【仮】状態の変化を記録する
  logAudio("再生", `作り直した：${reason}`); // 【仮】

  // 作った直後に一時停止になっていたら、動かす（ボタン操作の外だと失敗することがあるが、次の操作のときに getAudioContext が動かす）
  if (audioContext.state === "suspended") {
    logResume(audioContext, "再生", audioContext.resume()); // 【仮】
  }

  return audioContext;
}

/**
 * 音を鳴らしたあとに、時計が進んだかを確かめて、止まっていたら作り直す関数（2026/12/02 追加）
 * 鳴らした 0.4 秒後に、時計がほとんど進んでいなければ「止まっている」と判断する。
 * （状態が running なのに時計が止まると、音を予約しても鳴らない）
 * 次の場合は、確かめない：
 *   ・確かめてから1秒たっていない（メトロノームなどで何度も呼ばれるため）
 *   ・仕組みを作ってから 1.5 秒たっていない（音が出はじめるまで時計が進まないことがあるため）
 *   ・確かめるときに、仕組みが入れ替わっている・running でない・画面が隠れている
 *     （一時停止や画面ロックは、ここの対象ではない）
 * 作り直しは3秒に1回まで。直らない端末でくり返さないため。
 * @param {AudioContext} context - 鳴らすのに使った土台
 * @param {{ isStillWanted: () => boolean, play: () => void } | null} retry
 *   作り直したあとに、同じ音を鳴らし直すための情報。isStillWanted は「その音が今も最新か」を調べる関数
 *   （その間に別の音を鳴らしていたら鳴らし直さない）。鳴らし直さないときは null
 */
function verifyClockAfterPlay(context, retry) {
  const nowMs = Date.now();

  // 確かめる間隔・作った直後の猶予を守る
  if (nowMs - lastVerifyAt < VERIFY_INTERVAL_MS) return;
  if (nowMs - contextCreatedAt < NEW_CONTEXT_GRACE_MS) return;
  lastVerifyAt = nowMs;

  // 鳴らした時点の時計
  const startClock = context.currentTime;

  setTimeout(() => {
    // 確かめる前提が崩れていたら、何もしない
    if (context !== audioContext) return;
    if (context.state !== "running") return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    // 時計が進んでいれば健全
    const advance = context.currentTime - startClock;
    if (advance >= VERIFY_MIN_ADVANCE) return;

    // 止まっている。ただし、作り直しの歯止めがかかっているときは何もしない
    if (Date.now() - lastRebuildAt < REBUILD_MIN_INTERVAL_MS) {
      logAudio("再生", `時計が止まっているが、直前に作り直したので今回は見送る（+${advance.toFixed(2)}秒）`); // 【仮】
      return;
    }

    // 作り直す前に、「鳴らし直すべきか」を調べておく（作り直すと鳴っていた音の情報が消えるため）
    const shouldReplay = retry !== null && retry.isStillWanted();

    logAudio("再生", `時計が止まっていた（${VERIFY_DELAY_MS}ms で +${advance.toFixed(2)}秒）→ 作り直す`); // 【仮】
    rebuildAudioContext("時計が止まっていた");

    // 同じ音を鳴らし直す
    if (shouldReplay) retry.play();
  }, VERIFY_DELAY_MS);
}

/**
 * 今鳴っている音を止める関数
 * 音量をすばやく 0 まで下げてから止める（急に止めると雑音が出るため）。
 * 何も鳴っていないときは、何もしない。
 */
export function stopTone() {
  // 何も鳴っていないとき
  if (currentOscillator === null) {
    return;
  }

  // 今の時刻（AudioContext が動きはじめてからの秒数）
  const now = audioContext.currentTime;

  // 予定していた音量の変化を取り消して、今の音量から 0 まで下げる
  currentGain.gain.cancelScheduledValues(now);
  currentGain.gain.setValueAtTime(currentGain.gain.value, now);
  currentGain.gain.linearRampToValueAtTime(0, now + QUICK_STOP_TIME);

  // 音量が 0 になった時点で、音を作る部品を止める
  currentOscillator.stop(now + QUICK_STOP_TIME);

  // 「何も鳴っていない」状態に戻す
  currentOscillator = null;
  currentGain = null;
}

/**
 * 指定した周波数の音を、決まった長さだけ鳴らす関数
 * 前の音が鳴っている途中なら、それを止めてから鳴らす。
 * @param {number} frequency - 鳴らす音の周波数（Hz）
 * @param {number} duration - 鳴らす長さ（秒）。指定しないときは 0.8 秒
 */
export function playTone(frequency, duration = 0.8) {
  // 音を扱う土台を用意する
  const context = getAudioContext();

  // 前の音が鳴っていれば止める（音が重なって濁るのを防ぐ）
  stopTone();

  // 今の時刻（AudioContext が動きはじめてからの秒数）
  const now = context.currentTime;

  // ----- 音を作る部品（OscillatorNode） -----
  const oscillator = context.createOscillator();

  // 波の形を「のこぎり波」にする。倍音をたくさん含んでいて、弦楽器に少し近い音になる
  oscillator.type = "sawtooth";

  // 音の高さ（周波数）を決める
  oscillator.frequency.value = frequency;

  // ----- 音をやわらかくする部品（BiquadFilterNode） -----
  const filter = context.createBiquadFilter();

  // 「lowpass」は、決めた周波数より高い成分を弱めるフィルター
  // のこぎり波はそのままだときつい音なので、高い倍音を弱めてやわらかくする
  filter.type = "lowpass";
  filter.frequency.value = FILTER_FREQUENCY;

  // ----- 音量を決める部品（GainNode） -----
  const gain = context.createGain();

  // 音量を 0 からはじめて、短い時間で決めた大きさまで上げる
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(VOLUME, now + ATTACK_TIME);

  // 終わりの少し前まで音量を保ち、最後に 0 まで下げる
  gain.gain.setValueAtTime(VOLUME, now + duration - RELEASE_TIME);
  gain.gain.linearRampToValueAtTime(0, now + duration);

  // ----- 部品をつなぐ：音を作る → やわらかくする → 音量を決める → スピーカー -----
  oscillator.connect(filter);
  filter.connect(gain);
  gain.connect(context.destination);

  // 鳴らしはじめる時刻と、止める時刻を予約する
  oscillator.start(now);
  oscillator.stop(now + duration);

  // 【仮】鳴らしたことと、0.5秒後に時計が進んでいるかを記録する
  logPlay(context, "再生", "お手本の音");

  // 今鳴っている音として覚えておく
  currentOscillator = oscillator;
  currentGain = gain;

  // 時計が止まっていたら、仕組みを作り直して、この音を鳴らし直す（その間に別の音を鳴らしていたら鳴らし直さない）
  verifyClockAfterPlay(context, {
    isStillWanted: () => currentOscillator === oscillator,
    play: () => playTone(frequency, duration),
  });

  // 音が最後まで鳴り終わったら、「何も鳴っていない」状態に戻す
  // （途中で次の音に切り替わっていた場合は、次の音の情報を消さないように何もしない）
  oscillator.onended = () => {
    if (currentOscillator === oscillator) {
      currentOscillator = null;
      currentGain = null;
    }
  };
}

/**
 * 短い合図の音を鳴らす関数
 * 渡された周波数の音を、1つずつ順に、短く鳴らす。
 * 澄んだ音（正弦波）を使い、鳴りはじめてすぐに音量を下げていく、鈴のような音にする。
 * playTone で鳴らしている音とは別に鳴るので、お手本の音を止めることはない。
 * @param {number[]} frequencies - 鳴らす音の周波数（Hz）の配列。例：[1768] なら1音、[1768, 2652] なら2音を続けて鳴らす
 */
export function playChime(frequencies) {
  // 音を扱う土台を用意する
  const context = getAudioContext();

  // 今の時刻（AudioContext が動きはじめてからの秒数）
  const now = context.currentTime;

  // 周波数を1つずつ取り出して、順に鳴らす
  frequencies.forEach((frequency, index) => {
    // この音を鳴らしはじめる時刻（1つ前の音が終わる時刻）
    const startTime = now + index * CHIME_NOTE_SECONDS;

    // この音を鳴らし終える時刻
    const endTime = startTime + CHIME_NOTE_SECONDS;

    // 音を作る部品。波の形は、倍音を含まない澄んだ「正弦波」にする
    const oscillator = context.createOscillator();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;

    // 音量を決める部品
    const gain = context.createGain();

    // 音量を 0 からすばやく上げて、そのあと終わりまでかけて 0 に下げる
    gain.gain.setValueAtTime(0, startTime);
    gain.gain.linearRampToValueAtTime(CHIME_VOLUME, startTime + 0.01);
    gain.gain.linearRampToValueAtTime(0, endTime);

    // 部品をつなぐ：音を作る → 音量を決める → スピーカー
    oscillator.connect(gain);
    gain.connect(context.destination);

    // 鳴らしはじめる時刻と、止める時刻を予約する
    oscillator.start(startTime);
    oscillator.stop(endTime);
  });

  // 【仮】鳴らしたことと、0.5秒後に時計が進んでいるかを記録する
  logPlay(context, "再生", "合図");

  // 時計が止まっていたら作り直す（合図は短いので、鳴らし直しはしない）
  verifyClockAfterPlay(context, null);
}

// ===== メトロノームの音に関する設定値 =====

// メトロノームの音の高さ（Hz）
const CLICK_FREQUENCY = 1000;

// メトロノームの音の大きさ（0〜1）
const CLICK_VOLUME = 0.3;

// メトロノームの音の長さ（秒）。とても短くして「コッ」という音にする
const CLICK_DURATION = 0.05;

/**
 * メトロノームの音（短い「コッ」という音）を1回鳴らす関数
 * 「通し」モードで、1拍ごとに呼ばれる。
 */
export function playClick() {
  // 音を鳴らすための土台（AudioContext）を取り出す
  const context = getAudioContext();

  // 今の時刻（AudioContextの中の時計。単位は秒）
  const now = context.currentTime;

  // 音のもと（発振器）を作る。sine は、まるい音の波
  const oscillator = context.createOscillator();
  oscillator.type = "sine";
  oscillator.frequency.value = CLICK_FREQUENCY;

  // 音量を調節する部品を作る
  const gain = context.createGain();

  // 最初は決めた音量で鳴らし、すぐに小さくしていく（「コッ」と短く切れる音になる）
  gain.gain.setValueAtTime(CLICK_VOLUME, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + CLICK_DURATION);

  // 発振器 → 音量 → スピーカー の順につなぐ
  oscillator.connect(gain);
  gain.connect(context.destination);

  // 今すぐ鳴らしはじめて、決めた長さで止める
  oscillator.start(now);
  oscillator.stop(now + CLICK_DURATION);

  // 【仮】鳴らしたことと、0.5秒後に時計が進んでいるかを記録する（1秒に1回まで）
  logPlay(context, "再生", "メトロノーム");

  // 時計が止まっていたら作り直す（クリックは鳴らし直さない。次の拍から鳴る）
  verifyClockAfterPlay(context, null);
}

// ===== メトロノームのページで使う、時刻を決めて鳴らす音 =====

// 1拍目（アクセント）の音の高さ（Hz）。ふつうの拍（1000Hz）より高くして、区別できるようにする
const ACCENT_CLICK_FREQUENCY = 1500;

/**
 * 音の時計の、今の時刻を返す関数
 * 音の時計は、音を扱う土台（AudioContext）が動きはじめてからの秒数。
 * （2026/12/02）土台を作り直したときは、前の時計の続きの数字になるようにしてある。
 * 音を「何秒の時点で鳴らす」と予約するときの、基準になる。
 * ブラウザの決まりで、ボタンを押したときの処理の中から、最初に呼ぶこと。
 * @returns {number} 今の時刻（秒）
 */
export function getAudioTime() {
  // 仕組みを作り直しても時刻が飛ばないように、clockOffset を足して返す
  return getAudioContext().currentTime + clockOffset;
}

/**
 * メトロノームの音（短い「コッ」という音）を、決めた時刻に鳴らす予約をする関数
 * その場で鳴らす playClick と違い、少し先の時刻を決めて予約するので、正確な間隔で鳴らせる。
 * @param {number} requestedTime - 鳴らす時刻（音の時計での秒数。getAudioTime で分かる今の時刻より、あとの時刻）
 * @param {boolean} isAccent - true のときは、1拍目用の高い音にする
 */
export function scheduleClick(requestedTime, isAccent) {
  // 音を鳴らすための土台（AudioContext）を取り出す
  const context = getAudioContext();

  // 渡された時刻は getAudioTime と同じ「作り直しをまたいで続く時刻」なので、今の土台の時計に直す
  // （作り直していなければ clockOffset は 0 で、そのまま）
  const time = requestedTime - clockOffset;

  // 音のもと（発振器）を作る。sine は、まるい音の波
  const oscillator = context.createOscillator();
  oscillator.type = "sine";

  // 1拍目は高い音、それ以外はふつうの高さにする
  oscillator.frequency.value = isAccent ? ACCENT_CLICK_FREQUENCY : CLICK_FREQUENCY;

  // 音量を調節する部品を作る
  const gain = context.createGain();

  // 鳴らす時刻に決めた音量ではじめて、すぐに小さくしていく（「コッ」と短く切れる音になる）
  gain.gain.setValueAtTime(CLICK_VOLUME, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + CLICK_DURATION);

  // 発振器 → 音量 → スピーカー の順につなぐ
  oscillator.connect(gain);
  gain.connect(context.destination);

  // 決めた時刻に鳴らしはじめて、決めた長さで止める予約をする
  oscillator.start(time);
  oscillator.stop(time + CLICK_DURATION);

  // 【仮】予約したことと、0.5秒後に時計が進んでいるかを記録する（1秒に1回まで）
  logPlay(context, "再生", "メトロノーム（予約）");

  // 時計が止まっていたら作り直す（予約した分は消えるが、次の拍から新しい仕組みで鳴る）
  verifyClockAfterPlay(context, null);
}

// ===== 音を出せる状態かどうか =====

/**
 * 今、音を出せる状態かどうかを返す関数
 * ブラウザは、ページを開いた直後は音を出せないようにしていて、
 * 画面を押して指を離す・クリックする・キーを押す、などの操作があってはじめて、音を出せるようになる。
 * @returns {boolean} true：音を出せる、false：まだ出せない（土台をまだ作っていないときも false）
 */
export function isAudioRunning() {
  return audioContext !== null && audioContext.state === "running";
}

/**
 * 音を出せる状態にしておく関数
 * 音を扱う土台（AudioContext）を用意して、止まっていれば動かす。音は鳴らさない。
 * ブラウザが「操作があった」と認める処理（指を離したとき・クリックしたとき・キーを押したとき）の中から呼ぶこと。
 */
export function unlockAudio() {
  getAudioContext();
}

// ===== いくつも同時に鳴らせる音（指板の図の重音に使う） =====

// 同時に鳴らす音1つぶんの大きさ（0〜1）
// 4つ同時に鳴らしても音が割れないように、playTone の音（0.2）より少し小さくする
const VOICE_VOLUME = 0.15;

// 音を止めるとき、音量がなめらかに小さくなっていく速さ（秒）
// この時間で、音量がおよそ 3分の1 になる。0.02 なら、0.1秒ほどでほぼ聞こえなくなる
const VOICE_FADE_TIME_CONSTANT = 0.02;

// 音量を下げはじめてから、音を作る部品を止めるまでの時間（秒）
const VOICE_STOP_DELAY = 0.15;

/**
 * 音を1つ鳴らしはじめて、その音を返す関数
 * playTone と違い、前の音を止めないので、いくつも同時に鳴らせる。
 * 止めるときは、返ってきた音を stopVoice に渡す。
 * @param {number} frequency - 鳴らす音の周波数（Hz）
 * @param {number} maxSeconds - 鳴らす長さの上限（秒）。stopVoice で止めなくても、この長さで止まる
 * @returns {{oscillator: OscillatorNode, gain: GainNode, startTime: number, context: AudioContext}} 鳴らしはじめた音
 *   oscillator：音を作る部品、gain：音量を決める部品、startTime：鳴らしはじめた時刻（音の時計での秒数）、
 *   context：この音を鳴らした土台（2026/12/02 追加。作り直しのあとに止めるとき、その音の土台の時計で止めるため）
 */
export function startVoice(frequency, maxSeconds) {
  // 音を扱う土台を用意する
  const context = getAudioContext();

  // 今の時刻（AudioContext が動きはじめてからの秒数）
  const now = context.currentTime;

  // ----- 音を作る部品：playTone と同じ「のこぎり波」 -----
  const oscillator = context.createOscillator();
  oscillator.type = "sawtooth";
  oscillator.frequency.value = frequency;

  // ----- 音をやわらかくする部品：playTone と同じく、高い倍音を弱める -----
  const filter = context.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = FILTER_FREQUENCY;

  // ----- 音量を決める部品 -----
  const gain = context.createGain();

  // 音量を 0 からはじめて、短い時間で決めた大きさまで上げる
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(VOICE_VOLUME, now + ATTACK_TIME);

  // 上限の長さの少し前まで音量を保ち、最後に 0 まで下げる
  gain.gain.setValueAtTime(VOICE_VOLUME, now + maxSeconds - RELEASE_TIME);
  gain.gain.linearRampToValueAtTime(0, now + maxSeconds);

  // ----- 部品をつなぐ：音を作る → やわらかくする → 音量を決める → スピーカー -----
  oscillator.connect(filter);
  filter.connect(gain);
  gain.connect(context.destination);

  // 鳴らしはじめる時刻と、上限の長さで止める時刻を予約する
  oscillator.start(now);
  oscillator.stop(now + maxSeconds);

  // 【仮】鳴らしたことと、0.5秒後に時計が進んでいるかを記録する（1秒に1回まで）
  logPlay(context, "再生", "重音・楽譜の音");

  // 時計が止まっていたら作り直す（押している音は鳴らし直さない。次に押したときから鳴る）
  verifyClockAfterPlay(context, null);

  return { oscillator: oscillator, gain: gain, startTime: now, context: context };
}

/**
 * startVoice で鳴らした音を止める関数
 * 鳴らしはじめてから minSeconds 秒たっていないときは、そこまで鳴らしてから止める。
 * 音量をなめらかに下げてから止めるので、「プツッ」という雑音が出にくい。
 * ブラウザがまだ音を出せない状態だったときは、ここで出せる状態にする（指を離したときに呼ぶので、出せるようになる）。
 * @param {{oscillator: OscillatorNode, gain: GainNode, startTime: number, context: AudioContext}} voice - startVoice が返した音
 * @param {number} minSeconds - 最低でも鳴らす長さ（秒）。指定しないときは 0（すぐに止める）
 */
export function stopVoice(voice, minSeconds = 0) {
  // 音を扱う土台を用意する（止まっていれば、ここで動かす）。
  // ※ 作り直しで土台が入れ替わっていても、この音は古い土台のものなので、止めるときの時計は voice.context を使う
  getAudioContext();
  const context = voice.context;

  try {
    // 音量を下げはじめる時刻：「今」と「鳴らしはじめてから minSeconds 秒後」の、遅いほう
    const stopTime = Math.max(context.currentTime, voice.startTime + minSeconds);

    // 予約してあった音量の変化のうち、下げはじめる時刻より後のもの（上限の長さで止める予定など）を取り消す
    voice.gain.gain.cancelScheduledValues(stopTime);

    // 下げはじめる時刻から、音量をなめらかに 0 に近づける
    voice.gain.gain.setTargetAtTime(0, stopTime, VOICE_FADE_TIME_CONSTANT);

    // 音量が十分に下がったころに、音を作る部品を止める
    voice.oscillator.stop(stopTime + VOICE_STOP_DELAY);
  } catch {
    // 古い土台が閉じられていて止められないときは、その音はもう鳴っていないので何もしない
  }
}

// ===== iPad・iPhone の「音の設定」（audioSession）を切り替える（2026/12/14 追加） =====

/**
 * 音の設定（navigator.audioSession.type）を切り替える関数（2026/12/14 追加）
 * iPad の Safari は、マイクを使ったあとに音の設定が「再生と録音（play-and-record）」のまま残り、
 * 音が小さくなったり出なくなったりすることがある。そのため、
 *   ・マイクを始める前：play-and-record にする
 *   ・マイクを止めたあと：playback（再生用）に戻す
 * という使い方をする。playback は、マナーモードでも Web Audio の音が出るようになる設定でもある。
 * audioSession がない端末（パソコン・Android など）では、何もしないで false を返す。
 * 切り替えの前後は、音の記録に残す。
 * @param {"auto"|"playback"|"play-and-record"|"ambient"|"transient"|"transient-solo"} type - 切り替えたい種類
 * @param {string} reason - 記録に残す理由の文
 * @returns {boolean} 切り替えを試せたら true、audioSession がない・失敗したら false
 */
export function setAudioSessionType(type, reason) {
  // audioSession がない端末では何もしない
  if (typeof navigator === "undefined" || !navigator.audioSession) {
    logAudio("音の設定", `切り替えできない（${reason}）：audioSession なし`); // 【仮】
    return false;
  }

  // 切り替える前の種類（記録用）
  const before = navigator.audioSession.type;

  try {
    navigator.audioSession.type = type;
  } catch (error) {
    // 切り替えに失敗しても、アプリは止めない
    logAudio("音の設定", `切り替え失敗（${reason}）：${error?.name ?? error}`); // 【仮】
    return false;
  }

  logAudio("音の設定", `type：${before} → ${navigator.audioSession.type}（${reason}）`); // 【仮】
  return true;
}

// ===== 【仮】音が鳴らなくなる原因を調べるためのテスト音・調べる用の操作（原因がわかったら消す） =====

/**
 * 【仮】テスト音を鳴らす関数（2026/12/01 追加）
 * 音の記録の［テスト音］ボタンから呼ぶ。ラ（440Hz）を0.5秒だけ鳴らす。
 * お手本の音と同じ仕組みで鳴らすので、「お手本の音が出ない」ときと同じ条件で試せる。
 * 記録には「鳴らした：テスト音」と、0.5秒後の時計の進みが残る。
 */
export function playTestTone() {
  // 鳴らす部分は playTone と同じ。記録の種類だけ「テスト音」にしたいので、先にテスト音として記録する
  const context = getAudioContext();
  logPlay(context, "再生", "テスト音");
  playTone(440, 0.5);
}

/**
 * 【仮】音の設定を playback にしてから、テスト音を鳴らす関数（2026/12/14 追加）
 * 音が出なくなったときに、「音の設定が原因か」を調べるためのボタン用。
 * これで音が出るようになれば、原因は端末の音の設定（マイクを使ったあとに残る設定など）と分かる。
 */
export function debugSwitchToPlayback() {
  setAudioSessionType("playback", "手動：再生用に切替");
  playTestTone();
}

/**
 * 【仮】音の仕組み（AudioContext）を作り直してから、テスト音を鳴らす関数（2026/12/14 追加）
 * 音が出なくなったときに、「今の仕組みだけの問題か」を調べるためのボタン用。
 * これで音が出るようになれば、原因は今の仕組み（長く使っている AudioContext）にある。
 */
export function debugRebuildAndPlay() {
  // まだ作っていないときのために、土台を用意してから作り直す（ボタンを押した処理の中なので、そのまま動きはじめる）
  getAudioContext();
  rebuildAudioContext("手動（作り直すボタン）");
  playTestTone();
}

/**
 * 【仮】ラ（440Hz）の短い音の WAV データを作り、再生できる URL にして返す関数（2026/12/14 追加）
 * audio 要素で鳴らすテスト用。最初と最後に音量をなだらかに変えて、雑音が出ないようにしてある。
 * @param {number} frequency - 音の高さ（Hz）
 * @param {number} seconds - 長さ（秒）
 * @returns {string} 再生に使える URL（使い終わったら URL.revokeObjectURL で片付ける）
 */
function makeBeepWavUrl(frequency, seconds) {
  const sampleRate = 22050;
  const count = Math.floor(sampleRate * seconds);

  // WAV ファイル：44バイトの見出し + 16ビットの音のデータ
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);

  // 見出しに文字を書き込むための小さな関数
  const writeText = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  // ----- WAV の見出し（モノラル・16ビット） -----
  writeText(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // 形式：PCM
  view.setUint16(22, 1, true); // チャンネル数：1（モノラル）
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, count * 2, true);

  // ----- 音のデータ（正弦波） -----
  for (let i = 0; i < count; i++) {
    // 出はじめ 0.01秒で音量を上げ、終わりの 0.05秒で下げる
    const fade = Math.min(1, i / (sampleRate * 0.01), (count - i) / (sampleRate * 0.05));
    const sample = Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.3 * fade;
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }

  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

/**
 * 【仮】audio 要素（Web Audio とは別の経路）で、短い音を鳴らす関数（2026/12/14 追加）
 * 音が出なくなったときに、「Web Audio の出口だけの問題か」を調べるためのボタン用。
 * これだけ音が出るなら、原因は Web Audio の出力の経路にある。
 * 鳴らせたか・失敗したかは、音の記録に残る。
 */
export function debugPlayWithAudioElement() {
  const url = makeBeepWavUrl(440, 0.5);
  const element = new Audio(url);

  // 鳴り終わったら、作ったデータを片付ける
  element.onended = () => URL.revokeObjectURL(url);

  // play は結果を Promise で返す。開始できたか・できなかったかを記録する
  element
    .play()
    .then(() => logAudio("再生", "audio要素で鳴らした：開始できた"))
    .catch((error) => {
      logAudio("再生", `audio要素で鳴らした：失敗（${error?.name ?? error}）`);
      URL.revokeObjectURL(url);
    });
}
