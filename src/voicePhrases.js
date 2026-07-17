// 播報詞庫(固定唸稿)+voiceKey——烤製與 runtime 共用(人聲鐵律:預烤 mp3,絕不 Web Speech)。
export function voiceKey(text) {
  let h = 0x811c9dc5;
  const s = String(text).replace(/\s+/g, "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export const PHRASES = [
  "比賽開始!",
  "漂亮的射門,進球了!",
  "守門員飛身撲救!",
  "斷球成功!",
  "傳球被攔截!",
  "最後三十秒,加油!",
  "終場!比賽結束!",
  "握手言和,好比賽!",
];
