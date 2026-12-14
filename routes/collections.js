'use strict';
const router = require('express').Router();
const axios = require('axios');
const Movie = require('../models/Movie');

const TMDB_KEY = process.env.TMDB_API_KEY || '';
const IMAGE_BASE = 'https://image.tmdb.org/t/p/';
const CACHE_TTL = 6 * 60 * 60 * 1000;
const FIELDS = '_id title tmdbId poster posterFallback backdrop description genre year rating quality language languages formats codecs duration releaseDate type createdAt updatedAt';

const HEROES = [
  {slug:'prabhas',name:'Prabhas',search:['Prabhas']},
  {slug:'allu-arjun',name:'Allu Arjun',search:['Allu Arjun']},
  {slug:'jr-ntr',name:'Jr. NTR',search:['N. T. Rama Rao Jr.','Jr NTR','NTR']},
  {slug:'ram-charan',name:'Ram Charan',search:['Ram Charan']},
  {slug:'mahesh-babu',name:'Mahesh Babu',search:['Mahesh Babu']},
  {slug:'pawan-kalyan',name:'Pawan Kalyan',search:['Pawan Kalyan']},
  {slug:'nani',name:'Nani',search:['Nani']},
  {slug:'vijay-deverakonda',name:'Vijay Deverakonda',search:['Vijay Deverakonda']},
  {slug:'ravi-teja',name:'Ravi Teja',search:['Ravi Teja']},
  {slug:'naga-chaitanya',name:'Naga Chaitanya',search:['Naga Chaitanya Akkineni','Naga Chaitanya']},
  {slug:'teja-sajja',name:'Teja Sajja',search:['Teja Sajja']},
  {slug:'sharwanand',name:'Sharwanand',search:['Sharwanand','Sharwanand Myneni']},
  {slug:'adivi-sesh',name:'Adivi Sesh',search:['Adivi Sesh']},
  {slug:'naveen-polishetty',name:'Naveen Polishetty',search:['Naveen Polishetty']},
  {slug:'siddu-jonnalagadda',name:'Siddu Jonnalagadda',search:['Siddhu Jonnalagadda','Siddu Jonnalagadda']},
  {slug:'vishwak-sen',name:'Vishwak Sen',search:['Vishwak Sen']},
  {slug:'kiran-abbavaram',name:'Kiran Abbavaram',search:['Kiran Abbavaram']},
  {slug:'sree-vishnu',name:'Sree Vishnu',search:['Sree Vishnu','Sri Vishnu']}
];

let cache = null;
let cacheExpires = 0;
let inFlight = null;
const bioCache = new Map();

function normalize(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
}
function releaseYear(value) {
  const match = String(value || '').match(/^(\d{4})/);
  return match ? Number(match[1]) : null;
}
function imageUrl(path) {
  return path ? IMAGE_BASE + 'w500' + path : '';
}
async function tmdb(path, params = {}) {
  if (!TMDB_KEY) throw new Error('TMDB_API_KEY is not configured');
  const response = await axios.get('https://api.themoviedb.org/3/' + path, {
    params: {api_key:TMDB_KEY,language:'en-US',...params}, timeout:12000
  });
  return response.data;
}
function selectPerson(results, query) {
  const target = normalize(query);
  const matches = (Array.isArray(results) ? results : []).filter(p => normalize(p.name) === target);
  matches.sort((a,b) => (b.popularity || 0) - (a.popularity || 0));
  return matches[0] || null;
}
async function findPerson(hero) {
  for (const query of hero.search) {
    try {
      const data = await tmdb('search/person',{query,include_adult:false,page:1});
      const found = selectPerson(data.results,query);
      if (found) return found;
    } catch (error) {
      if (process.env.NODE_ENV !== 'production') console.warn('[collections] search',hero.slug,error.message);
    }
  }
  return null;
}
async function concurrentMap(items,limit,worker) {
  const result = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      result[index] = await worker(items[index]);
    }
  }));
  return result;
}
async function buildCatalog() {
  if (!TMDB_KEY) throw new Error('TMDB_API_KEY is not configured');
  if (cache && Date.now() < cacheExpires) return cache;
  if (inFlight) return inFlight;

  inFlight = (async()=>{
    const resolved = await concurrentMap(HEROES,3,async hero=>{
      const person = await findPerson(hero);
      if (!person) return {hero,person:null,credits:[]};
      try {
        const data = await tmdb('person/' + person.id + '/movie_credits');
        return {hero,person,credits:Array.isArray(data.cast)?data.cast:[]};
      } catch (error) {
        if (process.env.NODE_ENV !== 'production') console.warn('[collections] credits',hero.slug,error.message);
        return {hero,person,credits:[]};
      }
    });

    const ids = [...new Set(resolved.flatMap(x=>x.credits.map(c=>String(c.id||'')).filter(Boolean)))];
    const [withTmdbId,withoutTmdbId] = await Promise.all([
      ids.length ? Movie.find({type:'movie',tmdbId:{$in:ids}}).select(FIELDS).lean() : [],
      Movie.find({type:'movie',$or:[{tmdbId:''},{tmdbId:null},{tmdbId:{$exists:false}}]}).select(FIELDS).lean()
    ]);
    const idMap = new Map();
    for (const movie of withTmdbId) {
      const id = String(movie.tmdbId || '');
      const old = idMap.get(id);
      if (id && (!old || new Date(movie.updatedAt||0)>new Date(old.updatedAt||0))) idMap.set(id,movie);
    }
    const legacyMap = new Map();
    for (const movie of withoutTmdbId) {
      const title = normalize(movie.title);
      if (!title) continue;
      const key = title + '|' + (Number(movie.year)||'');
      if (!legacyMap.has(key)) legacyMap.set(key,movie);
    }

    const people = resolved.map(({hero,person,credits})=>{
      const seen = new Set();
      const movies = [];
      for (const credit of credits) {
        let movie = idMap.get(String(credit.id||''));
        if (!movie) {
          const title = normalize(credit.title||credit.original_title);
          const year = releaseYear(credit.release_date);
          if (title && year) movie = legacyMap.get(title+'|'+year);
        }
        if (!movie || seen.has(String(movie._id))) continue;
        seen.add(String(movie._id));
        movies.push({
          ...movie,
          role:String(credit.character||'').trim(),
          creditOrder:Number.isFinite(Number(credit.order))?Number(credit.order):9999,
          creditReleaseDate:credit.release_date||''
        });
      }
      movies.sort((a,b)=>(Number(a.year)||releaseYear(a.creditReleaseDate)||0)-(Number(b.year)||releaseYear(b.creditReleaseDate)||0)||a.title.localeCompare(b.title));
      return {
        slug:hero.slug,name:hero.name,tmdbPersonId:person?.id||null,
        portrait:imageUrl(person?.profile_path),movieCount:movies.length,movies
      };
    });
    const result = {
      totalHeroes:HEROES.length,
      heroesWithMovies:people.filter(p=>p.movieCount>0).length,
      totalMatchedMovieCards:new Set(people.flatMap(p=>p.movies.map(m=>String(m._id)))).size,
      heroes:people.map(({movies,...person})=>person),
      bySlug:Object.fromEntries(people.map(person=>[person.slug,person]))
    };
    cache=result;
    cacheExpires=Date.now()+CACHE_TTL;
    return result;
  })();
  try { return await inFlight; }
  finally { inFlight=null; }
}

router.get('/heroes',async(_req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
  try {
    const data=await buildCatalog();
    res.json({
      totalHeroes:data.totalHeroes,
      heroesWithMovies:data.heroesWithMovies,
      totalMatchedMovieCards:data.totalMatchedMovieCards,
      heroes:data.heroes
    });
  } catch(error) {
    if (process.env.NODE_ENV!=='production') console.error('[collections/heroes]',error.message);
    res.status(TMDB_KEY?500:503).json({message:TMDB_KEY?'Unable to build hero collections right now.':'TMDB metadata is not configured.'});
  }
});

/* Compact profile preview for hero-card hover. */
router.get('/heroes/:slug/summary',async(req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
  try{
    const data=await buildCatalog(),person=data.bySlug[req.params.slug];
    if(!person)return res.status(404).json({message:'Hero collection not found.'});
    let biography='';const saved=person.tmdbPersonId?bioCache.get(person.tmdbPersonId):null;
    if(saved&&Date.now()<saved.expires)biography=saved.biography;
    else if(person.tmdbPersonId){
      try{const details=await tmdb('person/'+person.tmdbPersonId);biography=String(details.biography||'').trim();
        bioCache.set(person.tmdbPersonId,{biography,birthday:String(details.birthday||''),placeOfBirth:String(details.place_of_birth||''),expires:Date.now()+CACHE_TTL});
      }catch(error){if(process.env.NODE_ENV!=='production')console.warn('[collections/summary]',person.slug,error.message);}
    }
    res.json({name:person.name,portrait:person.portrait,movieCount:person.movieCount,biography});
  }catch(error){if(process.env.NODE_ENV!=='production')console.error('[collections/summary]',error.message);res.status(500).json({message:'Unable to load hero preview.'});}
});

router.get('/heroes/:slug',async(req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
  try {
    const data=await buildCatalog();
    const person=data.bySlug[req.params.slug];
    if (!person) return res.status(404).json({message:'Hero collection not found.'});
    let biography='',birthday='',placeOfBirth='';
    if (person.tmdbPersonId) {
      const saved=bioCache.get(person.tmdbPersonId);
      if (saved && Date.now()<saved.expires) {
        biography=saved.biography; birthday=saved.birthday; placeOfBirth=saved.placeOfBirth;
      } else {
        try {
          const details=await tmdb('person/'+person.tmdbPersonId);
          biography=String(details.biography||'').trim();
          birthday=String(details.birthday||'').trim();
          placeOfBirth=String(details.place_of_birth||'').trim();
          bioCache.set(person.tmdbPersonId,{biography,birthday,placeOfBirth,expires:Date.now()+CACHE_TTL});
        } catch(error) {
          if (process.env.NODE_ENV!=='production') console.warn('[collections] biography',person.slug,error.message);
        }
      }
    }
    res.json({
      hero:{slug:person.slug,name:person.name,portrait:person.portrait,movieCount:person.movieCount,biography,birthday,placeOfBirth},
      movies:person.movies
    });
  } catch(error) {
    if (process.env.NODE_ENV!=='production') console.error('[collections/detail]',error.message);
    res.status(TMDB_KEY?500:503).json({message:'Unable to load this filmography right now.'});
  }
});

module.exports=router;
