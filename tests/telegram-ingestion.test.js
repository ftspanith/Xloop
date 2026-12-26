'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  dedupeTelegramMessages,
  normalizeTelegramUrl,
  isJunkTelegramUrl,
  telegramMessageText,
  extractTelegramLinks,
  groupTelegramAlbumMessages,
  isAllowedTelegramDownloadUrl,
} = require('../utils/telegram-ingestion');
const { classifyUrl: classifyUrlForTest } = require('../utils/parser');

test('dedupes overlapping Telegram exports by channel and message id', () => {
  const messages = [
    { channel_id: '100', id: 7, text: 'first' },
    { channel_id: '100', id: 7, text: 'duplicate' },
    { channel_id: '200', id: 7, text: 'other channel' },
  ];
  const result = dedupeTelegramMessages(messages);
  assert.equal(result.length, 2);
  assert.equal(result[0].text, 'first');
});

test('normalizes protocol and trailing slash without changing query', () => {
  assert.equal(
    normalizeTelegramUrl('http://example.com/file/abc/?download=1'),
    'https://example.com/file/abc?download=1'
  );
});

test('filters known image/video CDN URLs but keeps file links', () => {
  assert.equal(isJunkTelegramUrl('https://cdn.example.com/poster/image.jpg'), true);
  assert.equal(isJunkTelegramUrl('https://files.example.com/movie.mkv'), false);
});

test('extracts visible text, text-link entities and inline keyboard URLs', () => {
  const value = telegramMessageText({
    text: [{ type: 'text', text: 'Movie' }, { type: 'text_link', text: 'Mirror', href: 'https://example.com/file' }],
    reply_markup: { inline_keyboard: [[{ text: 'Backup', url: 'https://backup.example/file' }]] },
  });
  assert.match(value, /Movie/);
  assert.match(value, /https:\/\/example\.com\/file/);
  assert.match(value, /https:\/\/backup\.example\/file/);
});

test('returns a safe empty extraction for malformed message arrays', () => {
  const result = extractTelegramLinks([null, {}, { id: 1, text: '' }], '2');
  assert.equal(result.links.length, 0);
  assert.equal(result.stats.uniqueMessages, 1);
  assert.equal(result.stats.skippedMessages, 1);
});


test('allowlist keeps GDFlix, HubCloud, TMBCloud, FilePress, FileBee, DriveNext and AppDrive cloud domains', () => {
  const allowed = [
    'https://gdflix.dev/file/abc',
    'https://new5.gdflix.io/file/abc',
    'https://hubcloud.foo/file/abc',
    'https://drivehub.online/file/abc',
    'https://tmbcloud.dev/file/abc',
    'https://rt.filepress.baby/file/abc',
    'https://filepress.in/file/abc',
    'https://fpgo.xyz/file/697055137587707fbf5b6726',
    'https://filebee.xyz/file/692bc110ab1e76e289ad0b50',
    'https://drivenext.store/dl/6z5l79f',
    'https://appdrive.info/file/eXOYFDPMzr',
    'https://appdrive.fit/file/AaqMvbmImr',
    'https://itsfriday.apexes.workers.dev/dl/161j0ia',
  ];
  for (const url of allowed) assert.equal(isAllowedTelegramDownloadUrl(url), true, url);
});

test('allowlist rejects website links, other direct hosts and shorteners', () => {
  const shorteners = [
    'https://gdtot.one/file/abc',
    'https://gdtot.dad/file/9221563668',
    'https://extralink.cfd/file/abc',
    'https://neolinks.sbs/file/27974897',
    'https://gtlinks.me/IN7yg',
    'https://gplinks.co/abc',
  ];
  for (const url of shorteners) {
    assert.equal(classifyUrlForTest(url), 'Shortlink', url);
    assert.equal(isAllowedTelegramDownloadUrl(url), false, url);
  }
  const rejected = [
    'https://example.com/watch/movie',
    'https://example.com/download/movie.mkv',
    'https://dtflix.ink/file/abc',
    'https://streamtape.com/v/abc',
    'https://not-a-provider.example/path?next=https://gdflix.dev/file/abc',
  ];
  for (const url of rejected) assert.equal(isAllowedTelegramDownloadUrl(url), false, url);
});

test('shared Telegram extraction retains approved cloud providers and rejects all other hosts', () => {
  const message = {
    channel_id: '123',
    id: 99,
    text: [
      'Example Movie (2024)',
      'Example.Movie.2024.1080p.WEB-DL.mkv',
      'GDFlix',
      'https://gdflix.dev/file/one',
      'HubCloud',
      'https://hubcloud.foo/file/two',
      'TMBCloud',
      'https://tmbcloud.dev/file/three',
      'FilePress',
      'https://filepress.in/file/four',
      'FileBee',
      'https://filebee.xyz/file/five',
      'DriveNext',
      'https://drivenext.store/dl/six',
      'AppDrive',
      'https://appdrive.info/file/seven',
      'Website',
      'https://example.com/download/eight.mkv',
      'Shortener',
      'https://gdtot.dad/file/nine',
    ].join('\n'),
  };
  const result = extractTelegramLinks([message], '1');
  assert.deepEqual(new Set(result.links.map((link) => link.host)), new Set(['GDFlix', 'HubCloud', 'TMBCloud', 'FilePress', 'DriveNext', 'AppDrive']));
  assert.equal(result.links.length, 7);
  assert.equal(result.stats.rejectedLinks, 2);
});


test('allowlist and normalizer handle rotated TLDs and rt.filepress.baby base domain', () => {
  const examples = [
    ['https://edge.gdflix.xyz/file/abc', 'GDFlix', 'https://gdflix.dev/file/abc'],
    ['https://mirror.hubcloud.app/file/abc', 'HubCloud', 'https://hubcloud.one/file/abc'],
    ['https://cdn.tmbcloud.cloud/file/abc', 'TMBCloud', 'https://tmbcloud.dev/file/abc'],
    ['https://new3.filepress.wiki/file/69f369712fa72da218e6e55f', 'FilePress', 'https://rt.filepress.baby/file/69f369712fa72da218e6e55f'],
    ['https://fpgo.xyz/file/697055137587707fbf5b6726', 'FilePress', 'https://rt.filepress.baby/file/697055137587707fbf5b6726'],
    ['https://filebee.xyz/file/692bc110ab1e76e289ad0b50', 'FileBee', 'https://rt.filepress.baby/file/692bc110ab1e76e289ad0b50'],
    ['https://www.drivenext.store/dl/6z5l79f', 'DriveNext', 'https://drivenext.store/dl/6z5l79f'],
    ['https://sub.appdrive.info/file/eXOYFDPMzr', 'AppDrive', 'https://appdrive.info/file/eXOYFDPMzr'],
  ];
  for (const [url, host, normalized] of examples) {
    assert.equal(isAllowedTelegramDownloadUrl(url), true, url);
    assert.equal(classifyUrlForTest(url), host, url);
    assert.equal(normalizeTelegramUrl(url), normalized, url);
  }
});

test('ItsFriday opaque worker URLs are ingested only on the exact host and /dl route', () => {
  const url = 'https://itsfriday.apexes.workers.dev/dl/161j0ia';
  assert.equal(isJunkTelegramUrl(url), false);
  assert.equal(isAllowedTelegramDownloadUrl(url), true);
  const extracted = extractTelegramLinks([{
    channel_id: '333', id: 161, text: [
      'Example Film (2026)',
      'Example.Film.2026.1080p.WEB-DL.TEL.mkv',
      url,
    ].join('\\n'),
  }], '1');
  assert.equal(extracted.links.length, 1);
  assert.equal(extracted.links[0].host, 'ItsFriday');
  assert.equal(extracted.links[0].url, url);
  assert.equal(isJunkTelegramUrl('https://other.apexes.workers.dev/dl/161j0ia'), true);
});

test('provider matching does not accept lookalike unrelated hostnames', () => {
  const rejected = [
    'https://notgdflix.example.com/file/abc',
    'https://gdflix.example.com/file/abc',
    'https://hubcloud.example.com/file/abc',
  ];
  for (const url of rejected) assert.equal(isAllowedTelegramDownloadUrl(url), false, url);
});


test('uses a descriptive filename instead of a generic cleaned heading', () => {
  const message = {
    channel_id: '456',
    id: 404,
    date: '2024-07-01',
    text: [
      'Movie 1080p',
      'The.Real.Film.2024.1080p.WEB-DL.HEVC.mkv',
      'https://mirror.gdflix.xyz/file/generic-title-test',
    ].join('\n'),
  };
  const result = extractTelegramLinks([message], '1');
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].title, 'The Real Film');
  assert.equal(result.links[0].rawTitle, 'The.Real.Film.2024.1080p.WEB-DL.HEVC.mkv');
  assert.equal(result.links[0].url, 'https://gdflix.dev/file/generic-title-test');
});


test('splits a single Telegram post containing multiple unrelated BluRay ISO movie entries', () => {
  const message = {
    channel_id: '789',
    id: 8801,
    date: '2026-11-27',
    text: [
      'Aadhavan (2009) AYNGARAN BluRay - BD50 - ORG [Tamil LPCM & DTS-HDMA5.1].iso [39.66 GB]',
      'https://gdflix.dev/file/aadhavan',
      '',
      'Angadi Theru (2010) AYNGARAN BluRay - BD50 - ORG [Tamil LPCM & DTS-HDMA5.1] ESub.iso [43.38 GB]',
      'https://gdflix.dev/file/angadi-theru',
      '',
      'Billa 2 (2012) API BD50 ORG UNTOUCHED TAMIL [LPCM & DTS-HDMA5.1] ESub.iso [39.77 GB]',
      'https://gdflix.dev/file/billa2-api',
      '',
      'Billa 2 (2012) SEYONS BluRay - BD50 -ORG [Tamil DTS-HDMA 5.1 & DD+5.1] ESub.iso [40.02 GB]',
      'https://gdflix.dev/file/billa2-seyons',
      '',
      'Thuppakki (2012) API BluRay - BD50 - ORG [Tamil DTS-HDMA5.1] ESub.iso [39.62 GB]',
      'https://gdflix.dev/file/thuppakki',
    ].join('\n'),
  };

  const result = extractTelegramLinks([message], '1');
  const byUrl = new Map(result.links.map(entry => [entry.url.split('/').pop(), entry]));

  assert.equal(result.links.length, 5);
  assert.equal(byUrl.get('aadhavan').title, 'Aadhavan');
  assert.equal(byUrl.get('aadhavan').year, 2009);
  assert.equal(byUrl.get('angadi-theru').title, 'Angadi Theru');
  assert.equal(byUrl.get('angadi-theru').year, 2010);
  assert.equal(byUrl.get('billa2-api').title, 'Billa 2');
  assert.equal(byUrl.get('billa2-seyons').title, 'Billa 2');
  assert.equal(byUrl.get('thuppakki').title, 'Thuppakki');
  assert.ok(result.links.every(entry => entry.messageId === 8801),
    'all split blocks keep the original Telegram message id');
});

test('does not split multiple editions or mirrors that belong to the same movie', () => {
  const message = {
    channel_id: '789',
    id: 8802,
    text: [
      'Billa 2 (2012) API BluRay BD50 [Tamil DTS-HD MA].iso [39.77 GB]',
      'https://gdflix.dev/file/billa2-edition-one',
      '',
      'Billa 2 (2012) SEYONS BluRay BD50 [Tamil DTS-HD MA].iso [40.02 GB]',
      'https://gdflix.dev/file/billa2-edition-two',
    ].join('\n'),
  };

  const result = extractTelegramLinks([message], '1');
  assert.equal(result.links.length, 2);
  assert.deepEqual(new Set(result.links.map(entry => entry.title)), new Set(['Billa 2']));
});

test('real link finder strips trailing punctuation, rejects root homepages, recovers prefix movies & tricky series', () => {
  const { isJunkTelegramUrl, normalizeTelegramUrl } = require('../utils/telegram-ingestion');

  assert.equal(normalizeTelegramUrl('https://rt.filepress.baby/file/abc123].'), 'https://rt.filepress.baby/file/abc123');
  assert.equal(isJunkTelegramUrl('https://gdflix.dev/'), true);
  assert.equal(isJunkTelegramUrl('https://gdlink.dev/'), true);

  const result = extractTelegramLinks([
    {
      channel_id: '901',
      id: 9901,
      text: [
        'Vikram (2022) 1080p BluRay x265 [15.31 GB]',
        'https://gdflix.dev/',
        'https://gdflix.dev/file/vikramreal]',
      ].join('\n'),
    },
    {
      channel_id: '901',
      id: 9902,
      text: [
        'Batman begins 1080p BluRay.mkv [11.2 GB]',
        'https://gdlink.dev/xfile/7398PIi6l3exWpI',
        '',
        'KGF - Chapter 1 (2018)',
        '2160p HQ SDR 10bit.mkv [16.74 GB]',
        'https://gdflix.dev/file/rI0mH1j3hKwo4pg',
      ].join('\n'),
    },
    {
      channel_id: '901',
      id: 9903,
      text: [
        '🎟 Opus.2025.2160p.NF.WEB-DL.DDP5.1.HEVC - Saon [13.52 GB]',
        'https://hubcloud.cx/drive/yezirlrpsneuml3',
      ].join('\n'),
    },
    {
      channel_id: '901',
      id: 9904,
      text: [
        '🎟 1923.S01.1080p.NF.WEB-DL.DDP5.1.HEVC - Saon [12.68 GB]',
        'https://hubcloud.foo/drive/i9vno9pnix1onld',
      ].join('\n'),
    },
    {
      channel_id: '901',
      id: 9905,
      text: [
        'Shinchan.E046.E044.[27-12-2025].[15.17-17.17].1080p.SONY.WEB-DL.AAC.2.0.H264-Rv.mkv [4.24 GB]',
        'https://gdflix.dev/file/XwxSYni98YPXD6O',
      ].join('\n'),
    },
  ], '2');

  const urls = result.links.map(l => l.url);
  assert.ok(!urls.includes('https://gdflix.dev/'), 'root provider homepage must not be emitted');
  assert.ok(urls.includes('https://gdflix.dev/file/vikramreal'), 'trailing ] must be cleaned cleanly');
  assert.ok(urls.includes('https://gdlink.dev/xfile/7398PIi6l3exWpI'), 'prefix movie before split must be recovered');
  assert.ok(urls.includes('https://gdflix.dev/file/rI0mH1j3hKwo4pg'), '2-line split movie must keep its link');

  const opus = result.links.find(l => l.messageId === 9903);
  assert.equal(opus?.title, 'Opus');
  assert.equal(opus?.year, 2025);

  const s1923 = result.links.find(l => l.messageId === 9904);
  assert.equal(s1923?.title, '1923');
  assert.equal(s1923?.isSeries, true);
  assert.equal(s1923?.season, 1);

  const shin = result.links.find(l => l.messageId === 9905);
  assert.equal(shin?.title, 'Shinchan');
  assert.equal(shin?.contentType, 'series');
  assert.equal(shin?.isSeries, true);
  assert.equal(shin?.episode, 46);
});


test('groups only Telegram album members with the same channel and grouped id', () => {
  const messages = [
    { channel_id: '10', id: 1, grouped_id: '900', text: 'Film (2024)', media: {
      className: 'MessageMediaDocument', document: { mimeType: 'video/mp4', size: 1200,
        attributes: [{ className: 'DocumentAttributeFilename', fileName: 'Film.2024.1080p.mkv' }] }
    } },
    { channel_id: '10', id: 2, grouped_id: '900', text: 'https://gdflix.dev/file/album', media: {
      className: 'MessageMediaDocument', document: { mimeType: 'video/x-matroska', size: 2400,
        attributes: [{ className: 'DocumentAttributeFilename', fileName: 'Film.2024.720p.mkv' }] }
    } },
    { channel_id: '10', id: 3, text: 'Different post' },
    { channel_id: '20', id: 4, grouped_id: '900', text: 'Other channel album' },
  ];
  const groups = groupTelegramAlbumMessages(messages);
  assert.equal(groups.length, 3);
  const album = groups.find(group => group.grouped_id === '900' && String(group.channel_id) === '10');
  assert.deepEqual(album.messageIds, [1, 2]);
  assert.equal(album.mediaFiles.length, 2);
  assert.match(album.text, /Film \(2024\)/);
  assert.match(album.text, /https:\/\/gdflix.dev\/file\/album/);
  assert.match(album.text, /Film\.2024\.1080p\.mkv/);
});

test('extractor keeps channel provenance and Telegram attachment bytes separate from cloud download size', () => {
  const message = {
    channel_id: '123456789', channel_name: 'Authorized Source', id: 808, date: '2026-12-01',
    text: ['Sample Media Film (2024)', 'Sample.Media.Film.2024.1080p.WEB-DL.mkv', 'https://gdflix.dev/file/media-evidence'].join('\n'),
    media: { className: 'MessageMediaDocument', document: { mimeType: 'video/x-matroska', size: 734003200,
      attributes: [
        { className: 'DocumentAttributeFilename', fileName: 'Sample.Media.Film.2024.1080p.WEB-DL.mkv' },
        { className: 'DocumentAttributeVideo', duration: 7200, w: 1920, h: 1080 }
      ] } }
  };
  const result = extractTelegramLinks([message], '2');
  assert.equal(result.links.length, 1);
  const entry = result.links[0];
  assert.equal(entry.sourceChannelId, 123456789);
  assert.equal(entry.sourceChannelTitle, 'Authorized Source');
  assert.deepEqual(entry.sourceMessageIds, [808]);
  assert.equal(entry.mediaFileName, 'Sample.Media.Film.2024.1080p.WEB-DL.mkv');
  assert.equal(entry.filename, 'Sample Media Film 2024 1080p WEB-DL.mkv');
  assert.equal(entry.mediaMimeType, 'video/x-matroska');
  assert.equal(entry.mediaSizeBytes, 734003200);
  assert.equal(entry.mediaDurationSeconds, 7200);
  assert.equal(entry.mediaWidth, 1920);
  assert.equal(entry.mediaHeight, 1080);
  assert.equal(entry.sourceAccount, '2');
});

test('text enrichment includes raw text entities, button arrays and attached filenames', () => {
  const value = telegramMessageText({
    raw_text: 'Sample Film',
    entities: [{ url: 'https://gdflix.dev/file/entity' }],
    mediaFiles: [{ fileName: 'Sample.Film.2026.1080p.mkv' }],
    buttons: [{ url: 'https://hubcloud.foo/file/button' }]
  });
  assert.match(value, /Sample Film/);
  assert.match(value, /https:\/\/gdflix.dev\/file\/entity/);
  assert.match(value, /Sample\.Film\.2026\.1080p\.mkv/);
  assert.match(value, /https:\/\/hubcloud.foo\/file\/button/);
});
