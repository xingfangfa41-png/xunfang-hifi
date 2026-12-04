// Sources: github.com/usbids/usbids and github.com/NordicSemiconductor/bluetooth-numbers-database.
const cache = new Map();
function table(file, parse) {
  if (!cache.has(file)) {
    cache.set(file, fetch(new URL('./assets/' + file, import.meta.url))
      .then(response => {
        if (!response.ok) throw Error('Device database unavailable');
        return response.text();
      }).then(parse).catch(() => { cache.delete(file); return null; }));
  }
  return cache.get(file);
}
function parseUsb(text) {
  const entries = new Map();
  let vendor;
  for (const line of text.split(/\r?\n/)) {
    if (/^C [\da-f]{2}\s/i.test(line)) break;
    const row = /^(\t?)([\da-f]{4})\s+(.+)$/i.exec(line);
    if (!row) continue;
    if (!row[1]) vendor = row[2];
    entries.set(row[1] ? vendor + ':' + row[2] : vendor, row[3].trim());
  }
  return entries;
}
const hex = n => n.toString(16).padStart(4, '0');
function labelIds(label) {
  const windows = /\bVID[_:]([a-f\d]{4})[&\s,]+PID[_:]([a-f\d]{4})\b/i.exec(label);
  const pair = windows || /(?:^|[\s(\[])([a-f\d]{4}):([a-f\d]{4})(?=$|[\s)\]])/i.exec(label);
  return pair && {vendor:parseInt(pair[1],16), product:parseInt(pair[2],16), code:windows ? windows[0] : pair[1] + ':' + pair[2]};
}
export async function describeDevice(kind, device) {
  const raw = (device.label || device.productName || device.name || '').trim();
  let ids = kind === 'usb' ? {vendor:device.vendorId, product:device.productId} : kind==='audio' ? labelIds(raw) : null;
  let vendor = device.manufacturerName || '', product = '', model = '';
  let namespace = 'usb';
  if (kind === 'bluetooth' && device.gatt?.connected) {
    try {
      const service = await device.gatt.getPrimaryService('device_information');
      const read = async key => {
        try { return await (await service.getCharacteristic(key)).readValue(); } catch { return null; }
      };
      const [pnp, manufacturer, number] = await Promise.all(['pnp_id','manufacturer_name_string','model_number_string'].map(read));
      const decode = value => value ? new TextDecoder().decode(value).replace(/\0/g,'').trim() : '';
      vendor = decode(manufacturer);
      model = decode(number);
      if (pnp?.byteLength >= 7 && [1,2].includes(pnp.getUint8(0))) {
        namespace = pnp.getUint8(0) === 2 ? 'usb' : 'bluetooth';
        ids = {vendor:pnp.getUint16(1,true), product:pnp.getUint16(3,true)};
      }
    } catch { /* Device information service is optional. */ }
  }
  if (ids && namespace === 'usb') {
    const entries = await table('usb.ids', parseUsb);
    const key = hex(ids.vendor);
    vendor ||= entries?.get(key) || '';
    product = entries?.get(key + ':' + hex(ids.product)) || '';
  } else if (ids) {
    const companies = await table('bluetooth-companies.json', JSON.parse);
    vendor ||= companies?.[ids.vendor] || '';
  }
  const clean = (ids?.code ? raw.replace(ids.code,'').replace(/\(\s*\)|\[\s*\]/g,'') : raw).trim();
  const parts = [...new Set([vendor, product || model].filter(Boolean))];
  const common = parts.join(' · ');
  const display = [...new Set([clean, common].filter(Boolean))].join(' · ');
  return {display: display || raw || (ids ? hex(ids.vendor)+':'+hex(ids.product) : '未命名设备'),
    candidates: [raw, clean, model, product, vendor+' '+model, vendor+' '+product].filter(value => value.trim() && value.trim() !== vendor)};
}

export function supportsUsbPicker() {
  const policy = document.permissionsPolicy || document.featurePolicy;
  return !!(globalThis.isSecureContext && navigator.usb?.requestDevice && policy?.allowsFeature?.('usb') !== false);
}
export function usbHint() {
  if (!globalThis.isSecureContext) return 'USB 识别需要 HTTPS，请从 https://xunfang-hifi.website 打开。';
  if (!supportsUsbPicker()) return '当前页面无法调用 USB 选择器。可直接手选型号调音；安卓也可用 Chrome 打开本站再试。';
  return '接好 Type-C 数字耳机或 USB 小尾巴，再点识别并在系统列表中选择设备。';
}

export async function pickUsb() {
  if (!supportsUsbPicker()) throw Error(usbHint());
  try { return await navigator.usb.requestDevice({filters:[]}); }
  catch (e) {
    if (e.name === 'NotFoundError') throw Error('未选中 USB 设备。如果列表为空，请检查手机是否识别到设备，也可以手动选型号。');
    if (['SecurityError','NotAllowedError'].includes(e.name)) throw Error('USB 权限受限，请在系统浏览器中直接打开本站后重试。');
    throw Error('读取 USB 设备失败，请重新插接后重试。');
  }
}
