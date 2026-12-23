// Stillcut original artwork. Run npm run summit to regenerate the bundled
// wallpaper and demo scene. Everything, including the tree line, is deterministic.
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

let s = 724152
const rand = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
const n = x => Math.round(x * 10) / 10
const path = (d, c, o = 1) => `<path d="${d}" fill="${c}" opacity="${o}"/>`
const line = (d, c, w, o = 1) =>
  `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" opacity="${o}" stroke-linecap="round"/>`
function slope(pts, c, count, max, alpha = 1) {
  let result = path(`M${pts.join(' ')}V1140H0Z`, c, alpha)
  const first = pts[0][0],
    last = pts.at(-1)[0]
  for (let i = 0; i < count; i++) {
    const x = first + (last - first) * rand()
    let j = 0
    while (pts[j + 1][0] < x) j++
    const [a, b] = pts[j],
      [u, v] = pts[j + 1]
    const y = b + ((v - b) * (x - a)) / (u - a)
    const size = max * (0.1 + 0.92 * rand() ** 1.5)
    result += `<use href="#fir" transform="translate(${n(x)} ${n(y + 4)}) scale(${n(size) / 100})" fill="${c}" opacity="${alpha}"/>`
  }
  return result
}
function plume(x, y, l, h, opacity) {
  return `<g transform="translate(${x} ${y}) scale(${l / 400} ${h / 60})" opacity="${opacity}">
  <path fill="#fff5d5" d="M0 50Q26 43 84 41Q114 25 172 32C181 6 217 2 256 5Q307 -2 341 17Q355 15 375 26L425 32L458 48L286 46L258 50L107 53L38 51Z"/>
  <path fill="#fff1cd" d="M142 60L408 54L309 62Z"/>
  </g>`
}
const fir = `<path id="fir" d="M-2 2L-2 -10L-21 -10L-11 -22L-19 -19L-10 -31L-16 -28L-9 -41L-14 -39L-7 -50L-11 -50L-6 -62L-9 -59L-4 -73L-6 -72L-2 -88L0 -100L4 -78L3 -78L7 -66L4 -67L9 -56L6 -57L13 -47L7 -49L15 -36L10 -39L18 -24L11 -29L19 -17L12 -21L21 -10L2 -11L2 2Z"/>`
const forest = (x, y, k, color) =>
  `<use href="#fir" transform="translate(${x} ${y}) scale(${k})" fill="${color}"/>`
let glints = ''
for (let i = 0; i < 110; i++) {
  const y = 834 + rand() * 255,
    x = rand() * 1600
  glints += line(
    `M${n(x)} ${n(y)}h${n(8 + rand() * 130)}`,
    Math.abs(x - 920) < 120 ? '#ffebc5' : '#bde6d9',
    n(1 + rand() * 3),
    n(0.2 + rand() * 0.5),
  )
}
let ridges = ''
for (let i = 0; i < 5; i++) {
  let d = 'M-10 622'
  for (let x = -10; x < 1720; x += 23 + rand() * 39) {
    const y =
      626 +
      i * 47 -
      (0.18 + 0.055 * i) * Math.abs(x - 915) +
      Math.sin(x * 0.025 + i) * 12 +
      Math.sin(x * 0.013 + i) * 23 +
      rand() * 18
    d += 'L' + n(x) + ' ' + n(y)
  }
  ridges += path(d + 'V850H-10Z', ['#ecd1bb', '#c6bdba', '#9eafbf', '#779fba', '#5189aa'][i])
}

const car = `<g id="cabin">
  <g stroke="#0f2d45" fill="none" stroke-linejoin="round">
    <path d="M104 -190L102 -159L123 -135V-56L155 -48V-17" stroke-width="11"/>
    <path d="M89 -174L108 -157L108 -70L76 -49V-18" stroke-width="6"/>
    <path d="M128 -190L106 -165L104 -124" stroke-width="5"/>
    <path d="M70 -60L166 -60L177 -40L62 -40Z" stroke-width="6"/>
    <path d="M50 -39L181 -39L187 -19H41Z" stroke-width="4"/>
    <g transform="translate(102 -183) rotate(-17)">
       <rect x="-55" y="-8" width="109" height="16" rx="6" fill="#152e41"/>
       <g fill="#234365" stroke-width="4">
       <circle cx="-43" cy="-7" r="11"/><circle cx="-15" cy="-7" r="11"/><circle cx="15" cy="-7" r="11"/><circle cx="43" cy="-7" r="11"/>
       </g>
       <path d="M-50 7L-42 14H44L52 7" stroke-width="4"/>
    </g>
  </g>
  <path d="M12 -18L201 -22L310 -4L316 8L10 15L-6 2Z" fill="#17344a"/>
  <path d="M12 -8L194 -11L302 4L317 20L319 164L296 193L191 215L19 208L-2 181L-8 39Z" fill="#9d2d29"/>
  <path d="M15 -7L197 -10L206 14L210 179L194 211L19 205L-1 178L-8 47L-5 8Z" fill="#ff522c"/>
  <path d="M196 -9L302 4L315 21L317 161L297 187L194 211L209 180L206 14Z" fill="#c53126"/>
  <path d="M-6 21L-9 128L207 127L317 121L314 27L303 16L196 3L6 5Z" fill="#153247"/>
  <path d="M3 121L7 29L15 17L45 16L43 120ZM52 120L53 16L103 16L102 120ZM113 119L113 16L156 15L159 119ZM168 119L165 15L186 15L195 24L199 118Z" fill="url(#glass)"/>
  <path d="M214 118L211 21L251 25L254 116ZM263 115L260 26L297 31L303 36L306 112Z" fill="url(#sideglass)"/>
  <path d="M3 120L6 69L18 60L43 81V120ZM52 119L53 86L78 69L94 78L103 65L102 120ZM113 119V74L128 80L143 67L158 77L159 119ZM168 119L167 77L177 69L197 85L199 119Z" fill="#497f8f" opacity=".47"/>
  <path d="M58 16L93 16L52 79V31ZM113 18L134 16L113 52ZM246 25L250 25L251 48L214 107V74Z" fill="#fff7cd" opacity=".5"/>
  <path d="M20 205L194 212L296 190L282 200L193 222L28 215L16 207Z" fill="#123046"/>
  <path d="M-4 129H208L318 123L318 130L207 139H-4Z" fill="#ffcf83"/>
  <path d="M-4 177L208 180L316 164L314 171L205 188L1 185Z" fill="#fa982e"/>
  <path d="M12 5L192 2L309 18L301 7L194 -7L15 -5Z" fill="#ff7440"/>
  <path d="M-6 148H205L315 140L313 156L207 169L-3 167Z" fill="#fb482b"/>
  <path stroke="#b23120" stroke-width="3" d="M48 128L47 182L56 207M107 128L108 207M163 128L165 181L161 210" fill="none"/>
  <path d="M78 164V158L108 144L141 158V164L108 151Z" fill="#fff3cd"/>
  <path d="M227 151L287 143" stroke="#fdd4a4" stroke-width="5"/>
  <path d="M8 145H40M172 145H197" stroke="#fff1d2" stroke-width="3"/>
  <path d="M4 20L-2 124M315 26L319 118M-5 136L-2 170M195 18L201 125" stroke="#f1b663" stroke-width="3" opacity=".65"/>
  <path d="M228 -6L295 4L308 10M5 -12L198 -17" stroke="#fff3cd" stroke-width="4" stroke-linecap="round"/>
</g>`

const scene = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1344" viewBox="0 0 1600 1120">
<defs>
 <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#3384c5"/><stop offset=".23" stop-color="#87c7e4"/><stop offset=".47" stop-color="#ffe4b9"/><stop offset=".76" stop-color="#ffbf8d"/></linearGradient>
 <radialGradient id="glow"><stop stop-color="#fff5bd" stop-opacity=".85"/><stop offset="1" stop-color="#fff1c7" stop-opacity="0"/></radialGradient>
 <linearGradient id="glass" x2=".15" y2="1"><stop stop-color="#468bb1"/><stop offset=".52" stop-color="#9ad3da"/><stop offset="1" stop-color="#ffe4b5"/></linearGradient>
 <linearGradient id="sideglass" x2=".2" y2="1"><stop stop-color="#285976"/><stop offset="1" stop-color="#9ad4db"/></linearGradient>
 <linearGradient id="peak" x2=".6" y2="1"><stop stop-color="#7399bd"/><stop offset="1" stop-color="#345e88"/></linearGradient>
 <linearGradient id="lake" x2="0" y2="1"><stop stop-color="#9ccfd5"/><stop offset=".6" stop-color="#3d9aaa"/><stop offset="1" stop-color="#227385"/></linearGradient>
 ${fir}${car}
</defs>
<path fill="url(#sky)" d="M0 0H1600V1120H0Z"/>
<circle cx="853" cy="369" r="444" fill="url(#glow)"/>
<circle cx="853" cy="369" r="156" fill="#fff4cc"/>
${plume(-220, 113, 558, 36, 0.74)}
${plume(30, 242, 671, 54, 0.74)}
${plume(488, 315, 375, 18, 0.68)}
${plume(1020, 258, 771, 74, 0.81)}
${plume(1270, 184, 491, 34, 0.86)}
${plume(530, 465, 497, 38, 0.78)}
${ridges}
<path fill="#6686ad" d="M880 671L1093 464L1136 435L1219 325L1236 333L1296 277L1331 304L1357 301L1434 224L1455 234L1465 214L1493 209L1607 129V746Z"/>
<path fill="#e1eff0" d="M1092 464L1219 325L1236 333L1296 277L1331 304L1357 301L1434 224L1455 234L1465 214L1493 209L1607 129L1588 229L1571 215L1497 303L1501 247L1438 280L1396 321L1421 262L1359 339L1328 336L1301 377L1305 322L1259 394L1277 322L1241 370L1218 355Z"/>
<path fill="#ffebca" d="M1355 305L1434 224L1455 234L1466 215L1494 209L1607 129L1540 209L1517 216L1503 236L1474 228L1436 249L1418 251Z"/>
<path fill="url(#peak)" d="M-15 117L84 190L151 265L206 239L269 215L303 159L326 164L358 121L389 141L441 218L469 229L536 298L572 306L606 356L664 369L705 420L768 461L788 505L913 598L1063 777L0 754Z"/>
<path fill="#365b83" d="M-15 117L84 190L151 265L80 298L95 347L9 384ZM88 380L206 239L269 215L303 159L326 164L358 121L291 298L270 307L264 345L194 414L177 521L121 521ZM365 136L469 229L535 299L570 306L606 356L662 368L705 420L626 391L553 407L492 381L462 310L419 286Z"/>
<path fill="#bedce6" d="M-12 111L84 190L145 258L104 245L73 220L37 229L25 170L-12 155ZM47 379L206 239L269 215L303 159L326 164L358 121L389 141L441 218L469 229L536 298L572 306L606 356L664 369L705 420L766 460L739 468L668 418L616 422L535 365L515 307L484 279L506 342L433 263L404 250L377 194L393 269L367 248L350 181L325 273L285 299L309 235L246 285L237 332L197 340L165 383L180 321L111 360Z"/>
<path fill="#fff1da" d="M173 267L269 215L303 159L326 164L358 121L389 141L441 218L469 229L536 298L490 277L466 236L428 229L365 156L361 196L347 167L297 226L285 201L230 254Z"/>
<path fill="#f3f1e4" d="M350 229L372 293L403 325L429 380L401 365L422 410L379 359L337 338L369 345L342 301ZM233 405L283 330L277 362L316 325L273 413L227 436L202 490ZM466 322L505 381L552 420L593 485L548 450L490 437L461 402L501 412Z"/>
<path fill="#4a7196" d="M0 415L82 330L120 428L173 448L206 429L310 555L397 510L471 551L551 478L580 490L638 454L694 545L780 590L1003 750H0Z"/>
<path fill="#376488" d="M1103 628L1230 453L1319 440L1353 415L1402 419L1442 374L1464 366L1477 342L1520 338L1610 241L1620 821L945 830Z"/>
${slope(
  [
    [0, 413],
    [100, 455],
    [170, 516],
    [236, 523],
    [301, 545],
    [356, 538],
    [436, 595],
    [515, 629],
    [639, 650],
    [730, 706],
    [896, 773],
    [979, 791],
    [1149, 755],
    [1281, 651],
    [1400, 603],
    [1533, 488],
    [1600, 479],
  ],
  '#387589',
  730,
  35,
)}
${slope(
  [
    [0, 484],
    [91, 565],
    [198, 609],
    [300, 615],
    [370, 655],
    [420, 679],
    [580, 718],
    [629, 751],
    [783, 785],
    [936, 821],
    [1112, 783],
    [1170, 745],
    [1270, 719],
    [1444, 574],
    [1521, 570],
    [1600, 547],
  ],
  '#226577',
  514,
  45,
)}
<path d="M0 814H1600V1120H0Z" fill="url(#lake)"/>
${glints}
${slope(
  [
    [0, 495],
    [96, 587],
    [166, 627],
    [199, 674],
    [277, 719],
    [346, 753],
    [452, 770],
    [547, 794],
    [584, 819],
    [724, 837],
    [750, 843],
    [981, 1190],
    [1600, 1210],
  ],
  '#1b5064',
  592,
  78,
)}
${slope(
  [
    [0, 1200],
    [565, 1190],
    [967, 908],
    [1102, 878],
    [1202, 816],
    [1299, 792],
    [1390, 741],
    [1441, 728],
    [1532, 643],
    [1600, 633],
  ],
  '#164d60',
  567,
  85,
)}
<path d="M244 824L413 813L499 825L507 842L544 857L810 870L731 877L217 871Z" fill="#e3ac5e"/>
<path d="M644 848L749 844L855 846L734 850Z" fill="#f4e3bf"/>
${line('M-80 655L1666 119', '#122d42', 5)}
${line('M-80 642L1666 106', '#122d42', 3)}
${line('M-80 666L1666 130', '#102c40', 1.8)}
${line('M-80 659L1666 123', '#fdd89f', 1.2)}
<use href="#cabin" transform="translate(930 507) scale(1.05)"/>
<use href="#cabin" transform="translate(306 580) scale(.31)"/>
<path d="M-30 690L204 819L390 834L459 850L511 890L700 955L857 1026L1091 1115L1623 1177L-6 1200Z" fill="#df9051"/>
<path d="M-30 817Q213 763 409 889L518 929L870 1064L905 1120L-10 1140Z" fill="#edb64e"/>
${slope(
  [
    [0, 670],
    [174, 794],
    [293, 839],
    [349, 875],
    [423, 884],
    [466, 907],
    [603, 985],
    [697, 1023],
    [807, 1048],
    [916, 1086],
    [999, 1143],
    [1600, 1190],
  ],
  '#175260',
  241,
  104,
)}
${slope(
  [
    [0, 830],
    [139, 863],
    [267, 964],
    [348, 971],
    [478, 1041],
    [630, 1097],
    [746, 1116],
    [1600, 1210],
  ],
  '#0a3748',
  253,
  160,
)}
${slope(
  [
    [0, 1215],
    [694, 1215],
    [931, 1059],
    [1043, 1044],
    [1133, 970],
    [1252, 948],
    [1333, 867],
    [1463, 810],
    [1526, 762],
    [1600, 770],
  ],
  '#123d4c',
  291,
  127,
)}
${forest(54, 928, 4.7, '#103a49')}${forest(132, 903, 3.55, '#103a49')}${forest(194, 998, 2.4, '#0e3346')}
${forest(1502, 961, 3.6, '#153e4c')}${forest(1448, 1025, 3.7, '#0f3445')}${forest(1375, 1100, 3.1, '#0e3245')}
${slope(
  [
    [0, 1135],
    [816, 1192],
    [1094, 1110],
    [1199, 1089],
    [1314, 1035],
    [1429, 977],
    [1481, 982],
    [1600, 905],
  ],
  '#0c2e42',
  170,
  162,
)}
${forest(1597, 1021, 5.6, '#0f3244')}${forest(284, 1110, 2.86, '#0c3043')}${forest(123, 1151, 4.1, '#0a2e3e')}
${line('M625 198q16 -13 38 3q3 -22 25 -28M552 160q15 -6 22 5q6 -13 19 -15M631 125q8 -3 19 5q1 -12 15 -14', '#28476b', 3)}
</svg>`
const raster = new Resvg(scene).render()
const pixels = raster.pixels
for (let i = 0; i < pixels.length; i += 4) {
  const speckle = (rand() + rand() - 1) * 6
  for (let j = 0; j < 3; j++) pixels[i + j] = Math.min(255, Math.max(0, pixels[i + j] + speckle))
}
// cwebp accepts an opaque RGB PPM stream. The generated wallpaper has no transparency.
const rgb = Buffer.alloc(1920 * 1344 * 3)
for (let i = 0, k = 0; i < pixels.length; i += 4) {
  rgb[k++] = pixels[i]
  rgb[k++] = pixels[i + 1]
  rgb[k++] = pixels[i + 2]
}
const input = Buffer.concat([Buffer.from('P6\n1920 1344\n255\n'), rgb])
const encoded = execFileSync('cwebp', ['-quiet', '-q', '88', '-m', '6', '-o', '-', '--', '-'], {
  input,
  maxBuffer: 16000000,
})
writeFileSync('web/public/summit.webp', encoded)
if (process.env.STILLCUT_ART_PREVIEW)
  writeFileSync(
    process.env.STILLCUT_ART_PREVIEW,
    new Resvg(scene, { fitTo: { mode: 'width', value: 870 } }).render().asPng(),
  )
console.log('Summit wallpaper generated', encoded.length)
