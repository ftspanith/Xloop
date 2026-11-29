'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { buildTitleCandidates, stringSimilarity, searchTMDB, searchOMDB } = require('../utils/tmdbSearch');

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
