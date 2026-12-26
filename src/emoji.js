const split = (s) => [...new Intl.Segmenter('de').segment(s)].map((x) => x.segment);
export const EMOJI = [
  ['Gesichter', '😀😃😄😁😆😅😂🤣🙂🙃😉😊😇🥰😍🤩😘😗😚😋😛😜🤪😝🤗🤭🤫🤔😐😑😶😏😒🙄😬😌😔😪🤤😴😷🤒🤕🤢🤮🤧🥵🥶😵🤯🤠🥳😎🤓😕😟🙁😮😲😳🥺😦😨😰😥😢😭😱😖😞😓😩😫🥱😤😡😠🤬😈💩👻🤖'],
  ['Hände & Herzen', '👍👎👌🤌✌️🤞🤟🤙👈👉👆👇👋🤚✋🖖👏🙌🤝🙏💪✍️🤳❤️🧡💛💚💙💜🖤🤍🤎💔💕💞💓💗💖💘💝💯💋'],
  ['Menschen & Tiere', '👶👧👦👩👨👵👴👪🤷‍♀️🤷‍♂️🤦‍♀️🤦‍♂️💃🕺🐶🐱🐭🐰🦊🐻🐼🐯🦁🐮🐷🐸🐵🐔🐧🐦🦉🦄🐝🦋🐢🐟🐬🌸🌹🌻🌳🍀'],
  ['Essen & Feiern', '🍎🍌🍓🍉🍇🥑🥕🍞🧀🍳🥨🍕🍔🍟🌮🍝🍣🍦🍰🎂🍪🍫🍿☕🍵🥤🍺🍷🥂🎉🎈🎁🎄🕯️🎆✨'],
  ['Unterwegs & Dinge', '☀️🌤️🌧️⛄🌈🌙⭐🔥🌊🏖️⛰️🏠🚗🚌🚲🚆✈️⚽🏀🎮🎵🎸📷📱💻💡📚🛒💶🔑⏰📍✅❌❓❗💤'],
].map(([name, s]) => [name, split(s)]);
// Eine Nachricht aus höchstens drei Smileys wird groß gezeigt.
export function isBigEmoji(s) {
  const t = s.replace(/\s/g, '');
  if (!t || t.length > 40 || !/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f]+$/u.test(t)) return false;
  return split(t).length <= 3;
}
