export function normalizeDevice(text) {
  return String(text).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
const prefixes = /^(?:default\s*[-–:]\s*|communications\s*[-–:]\s*|(?:headphones|headset|speakers|耳机|扬声器)\s*[(（])/i;
const suffixes = /(?:[)）]|\s+(?:stereo|hands-free ag audio|hands-free|立体声))\s*$/i;
function stripTransport(label) {
  let value = label.trim();
  for (let i=0;i<4;i++) value=value.replace(prefixes,"").replace(suffixes,"").trim();
  return normalizeDevice(value);
}
export function resolveDevice(label, names) {
  if (typeof label!=="string" || !label.trim() || label.length>200) return null;
  const key=stripTransport(label);
  if (key.length<4 || /^(?:default|usb|usbdevice|usbaudio|headphones|headset|扬声器|耳机|bluetooth|dac)$/.test(key)) return null;
  const exact=names.find(name=>normalizeDevice(name)===key);
  if(exact) return exact;
  const candidates=names.filter(name=>{
    const suffix=normalizeDevice(name.replace(/^\S+\s+/,""));
    return suffix===key && key.length>=4 && /[a-z]/.test(key) && /\d/.test(key);
  });
  return candidates.length===1 ? candidates[0] : null;
}
