import { readFileSync } from 'node:fs';
export function rtcAsset(path) {
  if (path === '/js/vendor/tryon-emitter.js')
    return readFileSync(
      new URL('../node_modules/eventemitter3/dist/eventemitter3.esm.min.js', import.meta.url),
      'utf8',
    );
  if (path === '/js/vendor/tryon-artc.js') {
    const sdk = readFileSync(
      new URL('../node_modules/aliyun-rtc-sdk/dist/aliyun-rtc-sdk.es.js', import.meta.url),
      'utf8',
    );
    if (!sdk.includes('from "eventemitter3"')) throw Error('Check RTC SDK dependencies');
    return sdk.replace('from "eventemitter3"', 'from "./tryon-emitter.js"');
  }
}
