'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { buildTitleCandidates, stringSimilarity, searchTMDB, searchOMDB, searchIMDBSuggestion, extractAlternateTitlesFromRaw } = require('../utils/tmdbSearch');
const { cleanTitleForApi, parseMessageBlock } = require('../utils/parser');

test('shared title engine includes sequel, Roman numeral and spelling variants', () => {
  const pushpa = buildTitleCandidates('Pushpa 2 The Rule', 'Pushpa 2 The Rule', 2024);
  assert.ok(pushpa.includes('Pushpa The Rule'));

  const baahubali = buildTitleCandidates('Baahubali II The Conclusion', 'Baahubali II The Conclusion', 2017);
  assert.ok(baahubali.includes('Baahubali 2 The Conclusion'));

  const hanuMan = buildTitleCandidates('Hanu-Man', 'Hanu-Man', 2024);
  assert.ok(hanuMan.includes('Hanu Man'));

  const dune = buildTitleCandidates('Dune: Part Two', 'Dune: Part Two', 2024);
  assert.ok(dune.includes('Dune: Part 2'));
});

test('shared title engine de-duplicates candidate strings and keeps direct title first', () => {
  const candidates = buildTitleCandidates('Hanu-Man', 'Hanu-Man', 2024);
  assert.equal(candidates[0], 'Hanu-Man');
  assert.equal(new Set(candidates.map(value => value.toLowerCase())).size, candidates.length);
});


test('removes a redundant dotted initialism when the same filename spells out the full title', () => {
  const filename = 'O.M.Operation.Mole.Udhiram.The.Blood.Wood.2026.1080p.NF.WEB-DL.TEL-HIN-TAM-KAN-MAL.DDP5.1.H.264-ALiEN.mkv [12.68 GB]';
  const expected = 'Operation Mole Udhiram The Blood Wood';

  assert.equal(cleanTitleForApi(filename, 2026), expected);
  const candidates = buildTitleCandidates(filename, cleanTitleForApi(filename, 2026), 2026);
  assert.equal(candidates[0], expected);

  const parsed = parseMessageBlock([
    filename,
    'https://gdflix.vip/file/4C7um3pjEsUkHmW',
  ].join('\n'), 9001, '2026-12-18');
  assert.ok(parsed);
  assert.equal(parsed.title, expected);
  assert.equal(parsed.year, 2026);
  assert.equal(parsed.downloads.length, 1);
});

test('leading initials are only removed when following words prove the expansion', () => {
  assert.equal(cleanTitleForApi('A.I. Artificial.Intelligence.2001.1080p.WEB-DL.mkv', 2001), 'Artificial Intelligence');
  assert.equal(cleanTitleForApi('O.M. Original.Movie.2024.1080p.WEB-DL.mkv', 2024), 'Original Movie');
  assert.equal(cleanTitleForApi('A Man Called Otto.2022.1080p.WEB-DL.mkv', 2022), 'A Man Called Otto');
  assert.equal(cleanTitleForApi('Spider-Man.2008.1080p.WEB-DL.mkv', 2008), 'Spider-Man');
});


test('filename-based alternate-title extraction expands a redundant leading initialism', () => {
  const filename = 'O.M.Operation.Mole.Udhiram.The.Blood.Wood.2026.1080p.NF.WEB-DL.TEL-HIN-TAM-KAN-MAL.DDP5.1.H.264-ALiEN.mkv';
  const alternates = extractAlternateTitlesFromRaw(filename, 'O M');
  assert.ok(alternates.includes('Operation Mole Udhiram The Blood Wood'));
});

test('IMDb poster fallback requires matching media type, title and release year', async () => {
  const originalGet = axios.get;
  axios.get = async url => {
    assert.match(url, /operation/);
    return { data: { d: [
      { id: 'tt20260001', l: 'Operation Mole Udhiram The Blood Wood', y: 2026, qid: 'movie',
        i: { imageUrl: 'https://m.media-amazon.com/images/M/poster.jpg' } },
      { id: 'tt20260002', l: 'Operation Mole Udhiram The Blood Wood', y: 2019, qid: 'movie',
        i: { imageUrl: 'https://m.media-amazon.com/images/M/wrong-year.jpg' } },
      { id: 'tt20260003', l: 'Operation Mole Udhiram The Blood Wood', y: 2026, qid: 'tvSeries',
        i: { imageUrl: 'https://m.media-amazon.com/images/M/wrong-type.jpg' } },
    ] } };
  };
  try {
    const result = await searchIMDBSuggestion(
      'Operation Mole Udhiram The Blood Wood', 2026, false
    );
    assert.ok(result);
    assert.equal(result.imdbId, 'tt20260001');
    assert.equal(result.poster, 'https://m.media-amazon.com/images/M/poster.jpg');
    assert.equal(result.year, 2026);
  } finally {
    axios.get = originalGet;
  }
});

test('IMDb poster fallback rejects a wrong-year title even when its name matches exactly', async () => {
  const originalGet = axios.get;
  axios.get = async () => ({ data: { d: [{
    id: 'tt20190001', l: 'Operation Mole Udhiram The Blood Wood', y: 2019, qid: 'movie',
    i: { imageUrl: 'https://m.media-amazon.com/images/M/wrong-year.jpg' },
  }] } });
  try {
    const result = await searchIMDBSuggestion('Operation Mole Udhiram The Blood Wood', 2026, false);
    assert.equal(result, null);
  } finally {
    axios.get = originalGet;
  }
});

test('shared metadata scorer exposes normalized string similarity', () => {
  assert.equal(stringSimilarity('Sample Movie', 'Sample Movie'), 1);
  assert.ok(stringSimilarity('Sample Movie', 'Sample Film') > 0);
  assert.ok(stringSimilarity('Sample Movie', 'Unrelated Title') < 0.5);
});


test('title matching tolerates spacing, punctuation and small spelling differences', () => {
  assert.equal(stringSimilarity('Hanu-Man', 'Hanu Man'), 1);
  assert.ok(stringSimilarity('DJTillu', 'DJ Tillu') >= 0.95);
  assert.ok(stringSimilarity('Ayyappanum-Koshiyum', 'Ayyappan Koshiyum') >= 0.9);
  assert.ok(stringSimilarity('Sample Movie', 'Unrelated Title') < 0.5);
});

test('title candidates include a compact spelling for joined-word catalogue titles', () => {
  const candidates = buildTitleCandidates('DJ Tillu', 'DJ Tillu', 2022);
  assert.ok(candidates.includes('DJTillu'));
});

test('a Telugu alternate title resolves to the canonical TMDB film only when the release year agrees', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    if (url.endsWith('/search/movie')) {
      return { data: { results: [{
        id: 39410, title: 'Enthiran', original_title: 'Enthiran',
        release_date: '2010-10-01', popularity: 80,
      }] } };
    }
    if (url.endsWith('/movie/39410/alternative_titles')) {
      return { data: { id: 39410, titles: [
        { iso_3166_1: 'IN', title: 'Robo' },
        { iso_3166_1: 'IN', title: 'Robot' },
      ] } };
    }
    if (url.endsWith('/movie/39410')) {
      return { data: {
        id: 39410, title: 'Enthiran', original_title: 'Enthiran',
        release_date: '2010-10-01', original_language: 'ta',
        genres: [], poster_path: null, backdrop_path: null,
      } };
    }
    if (url.includes('/search/')) return { data: { results: [] } };
    throw new Error('Unexpected mocked TMDB URL: ' + url);
  };

  try {
    const result = await searchTMDB('Robo', 2010, false, null, null, null, null, {
      tmdbKey: 'test-key', messageYear: 2010, yearHints: [2010],
    });
    assert.ok(result);
    assert.equal(result.tmdbId, '39410');
    assert.equal(result.title, 'Robo', 'keep the supplied Telugu catalogue title');
    assert.equal(result.year, 2010);
    const search = calls.find(call => call.url.endsWith('/search/movie'));
    assert.equal(search.params.primary_release_year, 2010);
    assert.equal(search.params.region, 'IN');
    assert.ok(calls.some(call => call.url.endsWith('/movie/39410/alternative_titles')));
  } finally {
    axios.get = originalGet;
  }
});

test('a short exact-title collision from a different decade is rejected even during relaxed search', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    if (url.includes('/search/')) {
      return { data: { results: [{
        id: 2019, title: 'Robo', original_title: 'Robo',
        release_date: '2019-07-12', media_type: url.endsWith('/search/multi') ? 'movie' : undefined,
        popularity: 250,
      }] } };
    }
    if (url.endsWith('/movie/2019')) {
      return { data: { id: 2019, title: 'Robo', release_date: '2019-07-12' } };
    }
    if (url.endsWith('/movie/2019/alternative_titles')) {
      return { data: { id: 2019, titles: [] } };
    }
    throw new Error('Unexpected mocked TMDB URL: ' + url);
  };

  try {
    const result = await searchTMDB('Robo', 2010, false, null, null, null, null, {
      tmdbKey: 'test-key', messageYear: 2010, yearHints: [2010],
    });
    assert.equal(result, null, 'the 2019 same-name result must never be selected for a 2010 request');
    assert.equal(calls.some(call => /\/movie\/2019$/.test(call.url)), false,
      'a decade-mismatched candidate must be rejected before its details are fetched');
  } finally {
    axios.get = originalGet;
  }
});

test('an explicit TMDB ID is rejected when neither its canonical nor alternate title matches', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async url => {
    calls.push(url);
    if (url.endsWith('/movie/777')) {
      return { data: {
        id: 777, title: 'Unrelated English Film', original_title: 'Unrelated English Film',
        release_date: '2010-04-01', genres: [],
      } };
    }
    if (url.endsWith('/movie/777/alternative_titles')) return { data: { titles: [] } };
    if (url.endsWith('/tv/777')) return { data: {} };
    if (url.includes('/search/')) return { data: { results: [] } };
    throw new Error('Unexpected mocked TMDB URL: ' + url);
  };

  try {
    const result = await searchTMDB('Robo', 2010, false, null, null, null, '777', {
      tmdbKey: 'test-key', messageYear: 2010, yearHints: [2010],
    });
    assert.equal(result, null);
    assert.ok(calls.includes('https://api.themoviedb.org/3/movie/777/alternative_titles'));
  } finally {
    axios.get = originalGet;
  }
});

test('long fuzzy titles still require a strong title match and a nearby release year', async () => {
  const originalGet = axios.get;
  axios.get = async url => {
    if (url.includes('/search/')) return { data: { results: [{
      id: 777, title: 'A Completely Different English Film',
      original_title: 'A Completely Different English Film',
      release_date: '2010-04-01', media_type: url.endsWith('/search/multi') ? 'movie' : undefined,
      popularity: 999,
    }] } };
    throw new Error('An unrelated title must not reach details: ' + url);
  };

  try {
    const result = await searchTMDB('Robo Science Fiction', 2010, false, null, null, null, null, {
      tmdbKey: 'test-key', messageYear: 2010, yearHints: [2010],
    });
    assert.equal(result, null);
  } finally {
    axios.get = originalGet;
  }
});

test('OMDb refuses a same-name movie when its year conflicts with the explicit title year', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    return { data: {
      Response: 'True', Title: 'Robo', Year: '2019', imdbID: 'tt2019000',
      Poster: 'https://example.invalid/robo-2019.jpg', Type: 'movie',
    } };
  };

  try {
    const result = await searchOMDB('Robo', 2010, false, 'test-key', { yearHints: [2010, 2019] });
    assert.equal(result, null);
    assert.ok(calls.every(call => call.params.y === 2010 || call.params.y === undefined));
  } finally {
    axios.get = originalGet;
  }
});

test('OMDb does not treat a short different canonical title as an alias without TMDB verification', async () => {
  const originalGet = axios.get;
  axios.get = async () => ({ data: {
    Response: 'True', Title: 'Enthiran', Year: '2010', imdbID: 'tt1305797',
    Poster: 'https://example.invalid/enthiran.jpg', Type: 'movie',
  } });

  try {
    const result = await searchOMDB('Robo', 2010, false, 'test-key', { yearHints: [2010] });
    assert.equal(result, null);
  } finally {
    axios.get = originalGet;
  }
});

test('OMDb accepts the exact title when both title and year agree', async () => {
  const originalGet = axios.get;
  axios.get = async () => ({ data: {
    Response: 'True', Title: 'Robo', Year: '2010', imdbID: 'tt2010000',
    Poster: 'https://example.invalid/robo-2010.jpg', Type: 'movie',
  } });

  try {
    const result = await searchOMDB('Robo', 2010, false, 'test-key', { yearHints: [2010] });
    assert.ok(result);
    assert.equal(result.title, 'Robo');
    assert.equal(result.year, 2010);
  } finally {
    axios.get = originalGet;
  }
});

test('Telegram upload date is not sent to TMDB as a release-year filter', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    if (url.includes('/search/')) {
      return {
        data: {
          results: [{
            id: 9876,
            title: 'Sample Movie',
            original_title: 'Sample Movie',
            release_date: '2010-01-01',
            popularity: 10,
          }],
        },
      };
    }
    if (url.endsWith('/movie/9876')) {
      return {
        data: {
          id: 9876,
          title: 'Sample Movie',
          release_date: '2010-01-01',
          genres: [],
          poster_path: null,
          backdrop_path: null,
        },
      };
    }
    throw new Error('Unexpected mocked TMDB URL: ' + url);
  };

  try {
    const result = await searchTMDB(
      'Sample Movie', null, false, null, '2026-11-24', null, null,
      { tmdbKey: 'test-key' }
    );
    assert.ok(result);
    assert.equal(result.tmdbId, '9876');
    const firstSearch = calls.find(call => call.url.includes('/search/movie'));
    assert.ok(firstSearch, 'movie search should be attempted');
    assert.equal(firstSearch.params.year, undefined, 'upload year must not filter a film released in another year');
  } finally {
    axios.get = originalGet;
  }
});

test('TMDB image catalogue supplies a verified portrait poster when the details record has none', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    if (url.endsWith('/search/movie')) {
      return { data: { results: [{
        id: 9877, title: 'Exact Poster Film', original_title: 'Exact Poster Film',
        release_date: '2020-05-01', popularity: 10,
      }] } };
    }
    if (url.endsWith('/movie/9877')) {
      return { data: {
        id: 9877, title: 'Exact Poster Film', original_title: 'Exact Poster Film',
        release_date: '2020-05-01', original_language: 'te',
        poster_path: null, backdrop_path: null, genres: [],
      } };
    }
    if (url.endsWith('/movie/9877/images')) {
      return { data: { posters: [
        { file_path: '/wide-banner.jpg', width: 1600, height: 900, aspect_ratio: 1.78, iso_639_1: 'en', vote_average: 10 },
        { file_path: '/english-poster.jpg', width: 1000, height: 1500, aspect_ratio: 0.67, iso_639_1: 'en', vote_average: 9 },
        { file_path: '/telugu-poster.jpg', width: 900, height: 1350, aspect_ratio: 0.67, iso_639_1: 'te', vote_average: 6 },
      ] } };
    }
    throw new Error('Unexpected mocked TMDB URL: ' + url);
  };

  try {
    const result = await searchTMDB('Exact Poster Film', 2020, false, null, null, null, null, {
      tmdbKey: 'test-key', messageYear: 2020,
    });
    assert.ok(result);
    assert.equal(result.poster, 'https://image.tmdb.org/t/p/w500/telugu-poster.jpg');
    assert.ok(calls.some(call => call.url.endsWith('/movie/9877/images')));
  } finally {
    axios.get = originalGet;
  }
});

test('retries transient ECONNRESET drops cleanly and resolves phonetic, superscript Square, parenthesized alt, undated, and OTT-drift titles', async () => {
  const originalGet = axios.get;
  let resetOnce = true;
  axios.get = async (url, config = {}) => {
    const q = String(config.params?.query || '');
    if (resetOnce && url.endsWith('/search/movie') && /Adarsha/i.test(q)) {
      resetOnce = false;
      const err = new Error('read ECONNRESET');
      err.code = 'ECONNRESET';
      throw err;
    }
    if (url.endsWith('/search/movie') && /Adarsha/i.test(q)) {
      return { data: { results: [{ id: 1496785, title: 'Aadarsha Kutumbam House No: 47 - AK47', original_title: 'ఆదర్శ కుటుంబం', release_date: '2026-10-30', popularity: 12 }] } };
    }
    if (url.endsWith('/movie/1496785')) {
      return { data: { id: 1496785, title: 'Aadarsha Kutumbam House No: 47 - AK47', original_language: 'te', release_date: '2026-10-30', genres: [], poster_path: '/ak47.jpg' } };
    }
    if (url.endsWith('/search/movie') && /Tillu/i.test(q)) {
      return { data: { results: [{ id: 1039482, title: '(Tillu)²', original_title: '(టిల్లు)²', release_date: '2024-03-29', popularity: 30 }] } };
    }
    if (url.endsWith('/movie/1039482')) {
      return { data: { id: 1039482, title: '(Tillu)²', original_language: 'te', release_date: '2024-03-29', genres: [], poster_path: '/tillu2.jpg' } };
    }
    if (url.endsWith('/search/movie') && /Sankranthiki Vasthunam/i.test(q)) {
      return { data: { results: [{ id: 1252936, title: 'Sankranthiki Vasthunam', original_title: 'సంక్రాంతికి వస్తున్నాం', release_date: '2025-01-14', popularity: 25 }] } };
    }
    if (url.endsWith('/movie/1252936')) {
      return { data: { id: 1252936, title: 'Sankranthiki Vasthunam', original_language: 'te', release_date: '2025-01-14', genres: [], poster_path: '/sv.jpg' } };
    }
    if (url.endsWith('/search/movie') && /Jai Sambasiva/i.test(q)) {
      return { data: { results: [{ id: 66497, title: 'Jai Sambasiva', original_title: 'Jai Sambasiva', release_date: '', popularity: 1 }] } };
    }
    if (url.endsWith('/movie/66497')) {
      return { data: { id: 66497, title: 'Jai Sambasiva', original_language: 'te', release_date: '', genres: [] } };
    }
    if (url.endsWith('/search/movie') && /Narai Ezhuthum Suyasaritham/i.test(q) && !config.params?.year) {
      return { data: { results: [{ id: 932186, title: 'Narai Ezhuthum Suyasaritham', original_title: 'నరై', release_date: '2015-08-01', popularity: 2 }] } };
    }
    if (url.endsWith('/movie/932186')) {
      return { data: { id: 932186, title: 'Narai Ezhuthum Suyasaritham', original_language: 'ta', release_date: '2015-08-01', genres: [] } };
    }
    if (url.endsWith('/alternative_titles')) return { data: { titles: [] } };
    return { data: { results: [] } };
  };

  try {
    const ak = await searchTMDB('Adarsha Kutumbam House No 47 AK 47', 2026, false, null, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(ak?.tmdbId, '1496785');

    const tillu = await searchTMDB('Tillu Square', 2024, false, null, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(tillu?.tmdbId, '1039482');

    const altParen = await searchTMDB('Sankranti.Ko.Anne.Vaale.Hai.(Sankranthiki.Vasthunam).2025.WEB-DL.mkv', 2025, false, null, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(altParen?.tmdbId, '1252936');

    const undated = await searchTMDB('Jai Sambasiva', 2012, false, null, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(undated?.tmdbId, '66497');

    const ottDrift = await searchTMDB('Narai Ezhuthum Suyasaritham', 2022, false, null, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(ottDrift?.tmdbId, '932186');
  } finally {
    axios.get = originalGet;
  }
});

test('series/TV show guards block false movie hijacks while resolving future-year titles, prefix-sliced shows, and Indian phonetic/vowel variants', async () => {
  const originalGet = axios.get;
  axios.get = async (url, config = {}) => {
    const q = String(config.params?.query || '');
    const ep = url.endsWith('/search/tv') ? 'tv' : url.endsWith('/search/movie') ? 'movie' : url.endsWith('/search/multi') ? 'multi' : '';
    if (ep) {
      // Unmatched TV shows that share an exact name with a movie
      if ((ep === 'movie' || ep === 'multi') && /^Dhee$/i.test(q)) {
        return { data: { results: [{ id: 38628, title: 'Dhee', original_title: 'Dhee', release_date: '2007-04-13', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 15 }] } };
      }
      if ((ep === 'movie' || ep === 'multi') && /^Devathai$/i.test(q)) {
        return { data: { results: [{ id: 371373, title: 'Devathai', original_title: 'Devathai', release_date: '1997-07-04', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 10 }] } };
      }
      if (ep === 'tv' && /^Blade Runner 2099$/i.test(q)) {
        return { data: { results: [{ id: 171802, name: 'Blade Runner 2099', original_name: 'Blade Runner 2099', first_air_date: '2026-09-01', popularity: 35 }] } };
      }
      if ((ep === 'movie' || ep === 'multi') && /^Blade Runner$/i.test(q)) {
        return { data: { results: [{ id: 78, title: 'Blade Runner', original_title: 'Blade Runner', release_date: '1982-06-25', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 120 }] } };
      }
      if (ep === 'tv' && /^Sa Re Ga Ma Pa$/i.test(q)) {
        return { data: { results: [{ id: 83126, name: 'Sa Re Ga Ma Pa', original_name: 'Sa Re Ga Ma Pa', first_air_date: '', popularity: 8 }] } };
      }
      if (ep === 'movie' && /^Gemini Ganeshanum Suruli Raajanum$/i.test(q)) {
        return { data: { results: [{ id: 412101, title: 'Gemini Ganeshanum Suruli Raajanum', original_title: 'ஜெமினி கணேசனும் சுருளி ராஜனும்', release_date: '2017-07-14', popularity: 9 }] } };
      }
      if (ep === 'movie' && /^Madhurame Jeevitham$/i.test(q)) {
        return { data: { results: [{ id: 1566124, title: 'Madhurame Jeevitham', original_title: 'Madhurame Jeevitham', release_date: '2026-02-14', popularity: 4 }] } };
      }
      if (ep === 'movie' && /^Panchatanthiram$/i.test(q)) {
        return { data: { results: [{ id: 49033, title: 'Panchatanthiram', original_title: 'பஞ்சதந்திரம்', release_date: '2002-06-28', popularity: 12 }] } };
      }
      if ((ep === 'movie' || ep === 'multi') && /^A Movie$/i.test(q)) {
        return { data: { results: [{ id: 1723424, title: 'A Movie About Yard Sales', original_title: 'A Movie About Yard Sales', release_date: '2026-01-01', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 5 }] } };
      }
      return { data: { results: [] } };
    }
    if (url.endsWith('/tv/171802')) return { data: { id: 171802, name: 'Blade Runner 2099', first_air_date: '2026-09-01', genres: [], poster_path: '/br2099.jpg' } };
    if (url.endsWith('/tv/83126')) return { data: { id: 83126, name: 'Sa Re Ga Ma Pa', first_air_date: '', genres: [], poster_path: '/srgmp.jpg' } };
    if (url.endsWith('/movie/412101')) return { data: { id: 412101, title: 'Gemini Ganeshanum Suruli Raajanum', release_date: '2017-07-14', genres: [], poster_path: '/ggsr.jpg' } };
    if (url.endsWith('/movie/1566124')) return { data: { id: 1566124, title: 'Madhurame Jeevitham', release_date: '2026-02-14', genres: [], poster_path: '/mj.jpg' } };
    if (url.endsWith('/movie/49033')) return { data: { id: 49033, title: 'Panchatanthiram', release_date: '2002-06-28', genres: [], poster_path: '/pt.jpg' } };
    if (url.includes('/season/') || url.includes('/alternative_titles')) return { data: { titles: [] } };
    return { data: {} };
  };

  try {
    // Episodic TV series must never falsely match unrelated same-name movies
    const dhee = await searchTMDB('Dhee', null, true, 21, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(dhee, null, 'Dhee S21 must not hijack 2007 movie');

    const devathai = await searchTMDB('Devathai', 2025, true, 1, null, null, null, { tmdbKey: 'test-key', yearHints: [2025] });
    assert.equal(devathai, null, 'Devathai (2025) S01 must not hijack 1997 movie');

    // Future title year preserved + prefix-sliced show + Indian phonetic variants resolved
    const br = await searchTMDB('Blade.Runner.2099.S01.1080p.WEB-DL.mkv', null, true, 1, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(br?.tmdbId, '171802');

    const srgmp = await searchTMDB('SA.RE.GA.MA.PA.India.s.Next.Singing.Sensation.S01.WEB-DL.mkv', null, true, 1, null, null, null, { tmdbKey: 'test-key' });
    assert.equal(srgmp?.tmdbId, '83126');

    const ggsr = await searchTMDB('Gemini Ganeshanum Suruli Rajanum', 2017, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2017] });
    assert.equal(ggsr?.tmdbId, '412101');

    const mj = await searchTMDB('Madhuramee Jeevitham', 2026, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2026] });
    assert.equal(mj?.tmdbId, '1566124');

    const pt = await searchTMDB('Panchantantram', 2002, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2002] });
    assert.equal(pt?.tmdbId, '49033');

    const genericMovie = await searchTMDB('A Movie', 2026, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2026] });
    assert.equal(genericMovie, null, 'generic heading "A Movie" must not match unrelated multi-word title');
  } finally {
    axios.get = originalGet;
  }
});

test('skips date/enhancement parentheticals, resolves South-Indian/Hindi transliterations, and blocks short Mr/Mrs prefix hijack', async () => {
  const { extractAlternateTitlesFromRaw } = require('../utils/tmdbSearch');

  // 1. Date tuples & AI enhancement tags never become alternate title queries
  const alts = extractAlternateTitlesFromRaw('Shinchan Dark Tama Tama (24-12-2025) (AI ENHANCED) 1080p.mkv');
  assert.deepEqual(alts, []);

  // 2. Trailing stopwords stripped from slice candidates
  const mrOfficeCandidates = buildTitleCandidates('Mr and Mrs Office', 'Mr and Mrs Office', 2025);
  assert.equal(mrOfficeCandidates.some(c => /^Mr and$/i.test(c)), false);

  const originalGet = axios.get;
  axios.get = async (url, config = {}) => {
    const q = String(config.params?.query || '');
    const ep = url.endsWith('/search/tv') ? 'tv' : url.endsWith('/search/movie') ? 'movie' : url.endsWith('/search/multi') ? 'multi' : '';
    if (ep) {
      if ((ep === 'movie' || ep === 'multi') && /^Ambasamuthiram Ambani$/i.test(q)) {
        return { data: { results: [{ id: 99105, title: 'Ambasamuthiram Ambani', original_title: 'அம்பாசமுத்திரம் அம்பானி', release_date: '2010-08-06', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 8 }] } };
      }
      if ((ep === 'movie' || ep === 'multi') && /^Kathputli$/i.test(q)) {
        return { data: { results: [{ id: 623560, title: 'Kathputli', original_title: 'कठपुतली', release_date: '2020-09-01', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 7 }] } };
      }
      if ((ep === 'tv' || ep === 'multi') && /^Mr\.?\s+and\s+Mrs\.?$/i.test(q)) {
        return { data: { results: [{ id: 999001, name: 'Mr. and Mrs.', original_name: 'Mr. and Mrs.', first_air_date: '2025-01-01', media_type: ep === 'multi' ? 'tv' : undefined, popularity: 12 }] } };
      }
      if ((ep === 'movie' || ep === 'multi') && /24-12-2025/.test(q)) {
        return { data: { results: [{ id: 999002, title: 'Hatay: 12-24 Eylül 2025', original_title: 'Hatay: 12-24 Eylül 2025', release_date: '2025-12-24', media_type: ep === 'multi' ? 'movie' : undefined, popularity: 5 }] } };
      }
      return { data: { results: [] } };
    }
    if (url.endsWith('/movie/99105')) return { data: { id: 99105, title: 'Ambasamuthiram Ambani', release_date: '2010-08-06', genres: [], poster_path: '/ambani.jpg' } };
    if (url.endsWith('/movie/623560')) return { data: { id: 623560, title: 'Kathputli', release_date: '2020-09-01', genres: [], poster_path: '/kathputli.jpg' } };
    if (url.endsWith('/tv/999001')) return { data: { id: 999001, name: 'Mr. and Mrs.', first_air_date: '2025-01-01', genres: [], poster_path: '/mrandmrs.jpg' } };
    if (url.endsWith('/movie/999002')) return { data: { id: 999002, title: 'Hatay: 12-24 Eylül 2025', release_date: '2025-12-24', genres: [], poster_path: '/hatay.jpg' } };
    if (url.includes('/season/') || url.includes('/alternative_titles')) return { data: { titles: [] } };
    return { data: {} };
  };

  try {
    const ambani = await searchTMDB('Ambasamudram Ambani', 2010, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2010] });
    assert.equal(ambani?.tmdbId, '99105');

    const katputli = await searchTMDB('Katputli', 2020, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2020] });
    assert.equal(katputli?.tmdbId, '623560');

    const mrOffice = await searchTMDB('Mr and Mrs Office', 2025, true, 1, null, null, null, { tmdbKey: 'test-key', yearHints: [2025] });
    assert.equal(mrOffice, null, 'short prefix "Mr and Mrs" must not hijack unrelated show "Mr. and Mrs."');

    const shinchan = await searchTMDB('Shinchan Dark Tama Tama (24-12-2025) (AI ENHANCED)', 2025, false, null, null, null, null, { tmdbKey: 'test-key', yearHints: [2025] });
    assert.equal(shinchan, null, 'date parenthetical (24-12-2025) must not trigger false match');
  } finally {
    axios.get = originalGet;
  }
});

test('Aha Unstoppable season four resolves to the Telugu TV series and season artwork', async () => {
  const originalGet = axios.get;
  const calls = [];
  axios.get = async (url, config = {}) => {
    calls.push({ url, params: config.params || {} });
    if (url.endsWith('/tv/154823')) {
      return { data: {
        id: 154823,
        name: 'Unstoppable with NBK',
        first_air_date: '2021-11-04',
        original_language: 'te',
        poster_path: '/show-poster.jpg',
        backdrop_path: '/show-backdrop.jpg',
        number_of_seasons: 4,
        genres: [{ name: 'Talk' }, { name: 'Reality' }],
        overview: 'Telugu talk show hosted by Nandamuri Balakrishna.',
      } };
    }
    if (url.endsWith('/tv/154823/season/4')) {
      return { data: {
        air_date: '2024-10-25',
        poster_path: '/season-four-poster.jpg',
        overview: 'Season four of Unstoppable.',
      } };
    }
    throw new Error('Unrelated movie or TV search must not run for the curated Aha title: ' + url);
  };

  try {
    const result = await searchTMDB('Unstoppable', 2023, true, 4, null, null, null, {
      tmdbKey: 'test-key',
      messageYear: 2023,
      useCache: false,
    });
    assert.ok(result);
    assert.equal(result.tmdbId, '154823');
    assert.equal(result.title, 'Unstoppable');
    assert.equal(result.canonicalTitle, 'Unstoppable with NBK');
    assert.equal(result.type, 'series');
    assert.equal(result.originalLanguage, 'Telugu');
    assert.equal(result.seasonYear, 2024);
    assert.equal(result.seasonPoster, 'https://image.tmdb.org/t/p/w500/season-four-poster.jpg');
    assert.equal(calls.length, 2);
    assert.ok(calls.some(call => call.url.endsWith('/tv/154823')));
    assert.ok(calls.some(call => call.url.endsWith('/tv/154823/season/4')));
  } finally {
    axios.get = originalGet;
  }
});
