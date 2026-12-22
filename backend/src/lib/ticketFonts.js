// The fonts that draw the letters of other languages on the tickets sent to
// the restaurant's network printers (lib/ticketImage.js): Chinese (with
// Japanese kana), Korean, Thai and Arabic, from Google's Noto fonts
// (SIL Open Font Licence), installed as npm packages. A ticket's English
// letters are drawn from the printer-style bitmap font (lib/ticketFont.js);
// any letter it lacks is drawn with these, through Pango (in sharp), which
// also joins and places them as each language needs.
//
// sharp's fontconfig is told where they are by a fonts.conf of our own,
// set before the first text is drawn.
var fs = require('fs');
var os = require('os');
var path = require('path');

var PACKAGES = ['noto-sans-sc', 'noto-sans-kr', 'noto-sans-thai', 'noto-sans-arabic'];
var FAMILY = 'Noto Sans SC, Noto Sans KR, Noto Sans Thai, Noto Sans Arabic';

function dirs() {
  var out = [];
  PACKAGES.forEach(function (p) {
    try {
      var root = path.dirname(require.resolve('@expo-google-fonts/' + p + '/package.json'));
      ['400Regular', '700Bold'].forEach(function (w) { if (fs.existsSync(path.join(root, w))) out.push(path.join(root, w)); });
    } catch (e) { /* not installed: those letters are left out */ }
  });
  return out;
}

var ready = null;
// Whether the fonts are there (set up once, on first use).
function setUp() {
  if (ready !== null) return ready;
  var d = dirs();
  ready = d.length > 0;
  if (!ready || process.env.FONTCONFIG_FILE) return ready;
  try {
    var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bamboo-fonts-'));
    var conf = '<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n' +
      d.map(function (x) { return '  <dir>' + x.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</dir>\n'; }).join('') +
      '  <cachedir>' + dir + '</cachedir>\n</fontconfig>\n';
    fs.writeFileSync(path.join(dir, 'fonts.conf'), conf);
    process.env.FONTCONFIG_FILE = path.join(dir, 'fonts.conf');
  } catch (e) { ready = false; }
  return ready;
}

module.exports = { setUp: setUp, FAMILY: FAMILY };
