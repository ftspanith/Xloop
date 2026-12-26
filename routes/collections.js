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


/* ── Multi-region collections ────────────────────────────────────────────── */
const PERSON_GROUPS = {
  'tfi-heroines-tier-1': {region:'tfi',title:'TFI Heroines — Tier 1',label:'Heroines · Tier 1',kind:'people',tier:'TIER 1',people:[
    ['Rashmika Mandanna',['Rashmika Mandanna']],
    ['Samantha Ruth Prabhu',['Samantha Ruth Prabhu','Samantha Akkineni']],
    ['Sai Pallavi',['Sai Pallavi']],
    ['Sreeleela',['Sreeleela','Sree Leela']],
    ['Pooja Hegde',['Pooja Hegde']],
    ['Anushka Shetty',['Anushka Shetty']]
  ]},
  'tfi-heroines-tier-2': {region:'tfi',title:'TFI Heroines — Tier 2',label:'Heroines · Tier 2',kind:'people',tier:'TIER 2',people:[
    ['Mrunal Thakur',['Mrunal Thakur']],
    ['Meenakshi Chaudhary',['Meenakshi Chaudhary','Meenakshi Chowdhary']],
    ['Keerthy Suresh',['Keerthy Suresh']],
    ['Anupama Parameswaran',['Anupama Parameswaran']],
    ['Krithi Shetty',['Krithi Shetty']],
    ['Priyanka Arul Mohan',['Priyanka Arul Mohan','Priya Mohan']]
  ]},
  'tfi-heroines-tier-3': {region:'tfi',title:'TFI Heroines — Tier 3',label:'Heroines · Tier 3',kind:'people',tier:'TIER 3',people:[
    ['Mamitha Baiju',['Mamitha Baiju']],
    ['Vaishnavi Chaitanya',['Vaishnavi Chaitanya']],
    ['Kayadu Lohar',['Kayadu Lohar']],
    ['Nidhhi Agerwal',['Nidhhi Agerwal','Nidhi Agerwal']],
    ['Rukmini Vasanth',['Rukmini Vasanth']],
    ['Faria Abdullah',['Faria Abdullah']]
  ]},
  'hollywood-spider-stars': {region:'hollywood',title:'Spider-Man — Three Generations',label:'Spider-Man Stars',kind:'people',tier:'HOLLYWOOD',people:[
    ['Tobey Maguire',['Tobey Maguire']],
    ['Andrew Garfield',['Andrew Garfield']],
    ['Tom Holland',['Tom Holland']]
  ]},
  'bollywood-heroes': {region:'bollywood',title:'Bollywood Heroes',label:'Heroes',kind:'people',people:[
    ['Shah Rukh Khan',['Shah Rukh Khan']],
    ['Salman Khan',['Salman Khan']],
    ['Aamir Khan',['Aamir Khan']],
    ['Akshay Kumar',['Akshay Kumar']],
    ['Ajay Devgn',['Ajay Devgn']],
    ['Hrithik Roshan',['Hrithik Roshan']],
    ['Ranbir Kapoor',['Ranbir Kapoor']],
    ['Ranveer Singh',['Ranveer Singh']],
    ['Vicky Kaushal',['Vicky Kaushal']],
    ['Varun Dhawan',['Varun Dhawan']],
    ['Kartik Aaryan',['Kartik Aaryan']],
    ['Tiger Shroff',['Tiger Shroff']],
    ['Shahid Kapoor',['Shahid Kapoor']],
    ['John Abraham',['John Abraham']],
    ['Sunny Deol',['Sunny Deol']],
    ['Sidharth Malhotra',['Sidharth Malhotra']]
  ]},
  'bollywood-heroines': {region:'bollywood',title:'Bollywood Heroines',label:'Heroines',kind:'people',people:[
    ['Deepika Padukone',['Deepika Padukone']],
    ['Alia Bhatt',['Alia Bhatt']],
    ['Kareena Kapoor',['Kareena Kapoor','Kareena Kapoor Khan']],
    ['Katrina Kaif',['Katrina Kaif']],
    ['Priyanka Chopra',['Priyanka Chopra','Priyanka Chopra Jonas']],
    ['Kiara Advani',['Kiara Advani']],
    ['Kriti Sanon',['Kriti Sanon']],
    ['Shraddha Kapoor',['Shraddha Kapoor']],
    ['Anushka Sharma',['Anushka Sharma']],
    ['Taapsee Pannu',['Taapsee Pannu']],
    ['Vidya Balan',['Vidya Balan']],
    ['Janhvi Kapoor',['Janhvi Kapoor']],
    ['Sara Ali Khan',['Sara Ali Khan']],
    ['Triptii Dimri',['Triptii Dimri']],
    ['Yami Gautam',['Yami Gautam','Yami Gautam Dhar']],
    ['Mrunal Thakur',['Mrunal Thakur']]
  ]},
  'kollywood-heroes-tier-1': {region:'kollywood',title:'Kollywood Heroes — Tier 1',label:'Heroes · Tier 1',kind:'people',tier:'TIER 1',people:[
    ['Rajinikanth',['Rajinikanth']],
    ['Vijay',['Joseph Vijay','Vijay']],
    ['Ajith Kumar',['Ajith Kumar','Ajith']],
    ['Kamal Haasan',['Kamal Haasan']],
    ['Suriya',['Suriya','Surya Sivakumar']]
  ]},
  'kollywood-heroes-tier-2': {region:'kollywood',title:'Kollywood Heroes — Tier 2',label:'Heroes · Tier 2',kind:'people',tier:'TIER 2',people:[
    ['Sivakarthikeyan',['Sivakarthikeyan']],
    ['Dhanush',['Dhanush']],
    ['Vikram',['Vikram','Chiyaan Vikram']],
    ['Karthi',['Karthi']],
    ['Vijay Sethupathi',['Vijay Sethupathi']],
    ['Silambarasan TR (Simbu)',['Silambarasan','Silambarasan TR','Simbu']],
    ['Ravi Mohan (Jayam Ravi)',['Ravi Mohan','Jayam Ravi']]
  ]},
  'kollywood-heroines-tier-1': {region:'kollywood',title:'Kollywood Heroines — Tier 1',label:'Heroines · Tier 1',kind:'people',tier:'TIER 1',people:[
    ['Nayanthara',['Nayanthara']],
    ['Trisha Krishnan',['Trisha Krishnan','Trisha']],
    ['Samantha Ruth Prabhu',['Samantha Ruth Prabhu','Samantha Akkineni']],
    ['Sai Pallavi',['Sai Pallavi']],
    ['Keerthy Suresh',['Keerthy Suresh']]
  ]},
  'kollywood-heroines-tier-2': {region:'kollywood',title:'Kollywood Heroines — Tier 2',label:'Heroines · Tier 2',kind:'people',tier:'TIER 2',people:[
    ['Priyanka Arul Mohan',['Priyanka Arul Mohan','Priya Mohan']],
    ['Aishwarya Rajesh',['Aishwarya Rajesh']],
    ['Malavika Mohanan',['Malavika Mohanan']],
    ['Pooja Hegde',['Pooja Hegde']],
    ['Rashmika Mandanna',['Rashmika Mandanna']],
    ['Tamannaah Bhatia',['Tamannaah Bhatia','Tamannaah']]
  ]},
  'mollywood-heroes-tier-1': {region:'mollywood',title:'Mollywood Heroes — Tier 1',label:'Heroes · Tier 1',kind:'people',tier:'TIER 1',people:[
    ['Mohanlal',['Mohanlal']],
    ['Mammootty',['Mammootty']],
    ['Prithviraj Sukumaran',['Prithviraj Sukumaran']],
    ['Dulquer Salmaan',['Dulquer Salmaan']],
    ['Fahadh Faasil',['Fahadh Faasil','Fahadh Fazil']]
  ]},
  'mollywood-heroes-tier-2': {region:'mollywood',title:'Mollywood Heroes — Tier 2',label:'Heroes · Tier 2',kind:'people',tier:'TIER 2',people:[
    ['Tovino Thomas',['Tovino Thomas']],
    ['Nivin Pauly',['Nivin Pauly']],
    ['Asif Ali',['Asif Ali']],
    ['Kunchacko Boban',['Kunchacko Boban']],
    ['Basil Joseph',['Basil Joseph']],
    ['Unni Mukundan',['Unni Mukundan']]
  ]},
  'mollywood-heroines-tier-1': {region:'mollywood',title:'Mollywood Heroines — Tier 1',label:'Heroines · Tier 1',kind:'people',tier:'TIER 1',people:[
    ['Manju Warrier',['Manju Warrier']],
    ['Parvathy Thiruvothu',['Parvathy Thiruvothu','Parvathy']],
    ['Nazriya Nazim',['Nazriya Nazim']],
    ['Mamitha Baiju',['Mamitha Baiju']],
    ['Aishwarya Lekshmi',['Aishwarya Lekshmi']]
  ]},
  'mollywood-heroines-tier-2': {region:'mollywood',title:'Mollywood Heroines — Tier 2',label:'Heroines · Tier 2',kind:'people',tier:'TIER 2',people:[
    ['Kalyani Priyadarshan',['Kalyani Priyadarshan']],
    ['Nimisha Sajayan',['Nimisha Sajayan']],
    ['Nikhila Vimal',['Nikhila Vimal']],
    ['Anaswara Rajan',['Anaswara Rajan']],
    ['Darshana Rajendran',['Darshana Rajendran']],
    ['Samyuktha Menon',['Samyuktha Menon','Samyuktha']]
  ]}
};


function mergePersonGroup(region,title,label,sourceIds) {
  return {region,title,label,kind:'people',people:sourceIds.flatMap(id=>PERSON_GROUPS[id]?.people||[])};
}
const MERGED_PERSON_GROUPS = {
  'tfi-heroines': mergePersonGroup('tfi','TFI Heroines','Heroines',['tfi-heroines-tier-1','tfi-heroines-tier-2','tfi-heroines-tier-3']),
  'bollywood-heroes': mergePersonGroup('bollywood','Bollywood Heroes','Heroes',['bollywood-heroes']),
  'bollywood-heroines': mergePersonGroup('bollywood','Bollywood Heroines','Heroines',['bollywood-heroines']),
  'kollywood-heroes': mergePersonGroup('kollywood','Kollywood Heroes','Heroes',['kollywood-heroes-tier-1','kollywood-heroes-tier-2']),
  'kollywood-heroines': mergePersonGroup('kollywood','Kollywood Heroines','Heroines',['kollywood-heroines-tier-1','kollywood-heroines-tier-2']),
  'mollywood-heroes': mergePersonGroup('mollywood','Mollywood Heroes','Heroes',['mollywood-heroes-tier-1','mollywood-heroes-tier-2']),
  'mollywood-heroines': mergePersonGroup('mollywood','Mollywood Heroines','Heroines',['mollywood-heroines-tier-1','mollywood-heroines-tier-2'])
};
const LEGACY_GROUP_ALIASES = {
  'tfi-heroines-tier-1':'tfi-heroines','tfi-heroines-tier-2':'tfi-heroines','tfi-heroines-tier-3':'tfi-heroines',
  'kollywood-heroes-tier-1':'kollywood-heroes','kollywood-heroes-tier-2':'kollywood-heroes',
  'kollywood-heroines-tier-1':'kollywood-heroines','kollywood-heroines-tier-2':'kollywood-heroines',
  'mollywood-heroes-tier-1':'mollywood-heroes','mollywood-heroes-tier-2':'mollywood-heroes',
  'mollywood-heroines-tier-1':'mollywood-heroines','mollywood-heroines-tier-2':'mollywood-heroines'
};

const FILM_GROUPS = {
  'marvel-phase-one': {region:'hollywood',title:'Marvel Cinematic Universe — Phase One',label:'Marvel · Phase One',kind:'films',movies:[
    ['Iron Man',2008],['The Incredible Hulk',2008],['Iron Man 2',2010],['Thor',2011],
    ['Captain America: The First Avenger',2011],['The Avengers',2012]
  ]},
  'marvel-phase-two': {region:'hollywood',title:'Marvel Cinematic Universe — Phase Two',label:'Marvel · Phase Two',kind:'films',movies:[
    ['Iron Man 3',2013],['Thor: The Dark World',2013],['Captain America: The Winter Soldier',2014],
    ['Guardians of the Galaxy',2014],['Avengers: Age of Ultron',2015],['Ant-Man',2015]
  ]},
  'marvel-phase-three': {region:'hollywood',title:'Marvel Cinematic Universe — Phase Three',label:'Marvel · Phase Three',kind:'films',movies:[
    ['Captain America: Civil War',2016],['Doctor Strange',2016],['Guardians of the Galaxy Vol. 2',2017],
    ['Spider-Man: Homecoming',2017],['Thor: Ragnarok',2017],['Black Panther',2018],
    ['Avengers: Infinity War',2018],['Ant-Man and the Wasp',2018],['Captain Marvel',2019],
    ['Avengers: Endgame',2019],['Spider-Man: Far From Home',2019]
  ]},
  'marvel-phase-four': {region:'hollywood',title:'Marvel Cinematic Universe — Phase Four',label:'Marvel · Phase Four',kind:'films',movies:[
    ['Black Widow',2021],['Shang-Chi and the Legend of the Ten Rings',2021],['Eternals',2021],
    ['Spider-Man: No Way Home',2021],['Doctor Strange in the Multiverse of Madness',2022],
    ['Thor: Love and Thunder',2022],['Black Panther: Wakanda Forever',2022]
  ]},
  'marvel-phase-five': {region:'hollywood',title:'Marvel Cinematic Universe — Phase Five',label:'Marvel · Phase Five',kind:'films',movies:[
    ['Ant-Man and the Wasp: Quantumania',2023],['Guardians of the Galaxy Vol. 3',2023],
    ['The Marvels',2023],['Deadpool & Wolverine',2024],['Captain America: Brave New World',2025],['Thunderbolts*',2025]
  ]},
  'marvel-phase-six': {region:'hollywood',title:'Marvel Cinematic Universe — Phase Six',label:'Marvel · Phase Six',kind:'films',movies:[
    ['The Fantastic Four: First Steps',2025],['Spider-Man: Brand New Day',2026],
    ['Avengers: Doomsday',2026],['Avengers: Secret Wars',2027]
  ]},
  'x-men-collection': {region:'hollywood',title:'X-Men — Complete Film Collection',label:'X-Men Collection',kind:'films',movies:[
    ['X-Men',2000],['X2: X-Men United',2003],['X-Men: The Last Stand',2006],
    ['X-Men Origins: Wolverine',2009],['X-Men: First Class',2011],['The Wolverine',2013],
    ['X-Men: Days of Future Past',2014],['Deadpool',2016],['X-Men: Apocalypse',2016],
    ['Logan',2017],['Deadpool 2',2018],['Dark Phoenix',2019],['The New Mutants',2020],
    ['Deadpool & Wolverine',2024]
  ]}
};

const REGION_DEFS = [
  {id:'tfi',label:'TFI Collections',description:'Telugu cinema · heroes and heroines',groups:[
    {id:'tfi-heroes',label:'Heroes',kind:'people'},
    {id:'tfi-heroines',label:'Heroines',kind:'people'}
  ]},
  {id:'hollywood',label:'Hollywood Collections',description:'Spider-Man stars, Marvel phases and X-Men',groups:[
    {id:'hollywood-spider-stars',label:'Spider-Man Stars',kind:'people'},
    ...Object.entries(FILM_GROUPS).map(([id,g])=>({id,label:g.label,kind:g.kind}))
  ]},
  {id:'bollywood',label:'Bollywood Collections',description:'Hindi cinema · heroes and heroines',groups:[
    {id:'bollywood-heroes',label:'Heroes',kind:'people'},
    {id:'bollywood-heroines',label:'Heroines',kind:'people'}
  ]}
];

const groupPeopleCache = new Map();
const franchiseCache = new Map();
const groupById = id => MERGED_PERSON_GROUPS[id] || PERSON_GROUPS[id] || FILM_GROUPS[id] || null;
const personSlug = value => normalize(value).replace(/\s+/g,'-');

async function getGroupPeople(groupId) {
 const saved=groupPeopleCache.get(groupId); if(saved&&Date.now()<saved.expires)return saved.data;
 const group=groupById(groupId); if(!group)throw new Error('Collection group not found'); if(!TMDB_KEY)throw new Error('TMDB_API_KEY is not configured');
 const resolved=await concurrentMap(group.people,3,async ([name,search])=>{const config={slug:personSlug(name),name,search};const person=await findPerson(config);if(!person)return {...config,person:null,credits:[]};try{const data=await tmdb('person/'+person.id+'/movie_credits');return {...config,person,credits:Array.isArray(data.cast)?data.cast:[]};}catch(error){if(process.env.NODE_ENV!=='production')console.warn('[collections] credits',config.slug,error.message);return {...config,person,credits:[]};}});
 const credits=resolved.flatMap(item=>item.credits),tmdbIds=[...new Set(credits.map(item=>String(item.id||'')).filter(Boolean))];
 const [withTmdbId,legacy]=await Promise.all([tmdbIds.length?Movie.find({type:'movie',tmdbId:{$in:tmdbIds}}).select('_id title tmdbId year updatedAt').lean():[],Movie.find({type:'movie',$or:[{tmdbId:''},{tmdbId:null},{tmdbId:{$exists:false}}]}).select('_id title tmdbId year updatedAt').lean()]);
 const idMap=new Map();for(const movie of withTmdbId){const key=String(movie.tmdbId||''),old=idMap.get(key);if(key&&(!old||new Date(movie.updatedAt||0)>new Date(old.updatedAt||0)))idMap.set(key,movie);}
 const legacyMap=new Map();for(const movie of legacy){const title=normalize(movie.title);if(!title)continue;const key=title+'|'+(Number(movie.year)||''),old=legacyMap.get(key);if(!old||new Date(movie.updatedAt||0)>new Date(old.updatedAt||0))legacyMap.set(key,movie);}
 const people=resolved.map(({slug,name,person,credits:personCredits})=>{const matched=new Set();for(const credit of personCredits){let movie=idMap.get(String(credit.id||''));if(!movie){const title=normalize(credit.title||credit.original_title),year=releaseYear(credit.release_date);if(title&&year)movie=legacyMap.get(title+'|'+year);}if(movie)matched.add(String(movie._id));}return {slug,name,tmdbPersonId:person?.id||null,portrait:imageUrl(person?.profile_path),movieCount:matched.size,_matchedIds:[...matched]};});
 const data={people:people.map(({_matchedIds,...person})=>person),peopleWithMovies:people.filter(person=>person.movieCount>0).length,totalMatchedMovieCards:new Set(people.flatMap(person=>person._matchedIds)).size};groupPeopleCache.set(groupId,{data,expires:Date.now()+CACHE_TTL});return data;
}
const FILM_TITLE_ALIASES={'x2 x men united|2003':['X-Men 2','X2']};
async function getFranchiseMovies(groupId) {
 const saved=franchiseCache.get(groupId);if(saved&&Date.now()<saved.expires)return saved.data;const group=FILM_GROUPS[groupId];if(!group)throw new Error('Film collection not found');
 const docs=await Movie.find({type:'movie'}).select(FIELDS).lean(),normalized=new Map();for(const movie of docs){const key=normalize(movie.title)+'|'+(Number(movie.year)||'');if(!normalized.has(key))normalized.set(key,movie);const anyYear=normalize(movie.title);if(!normalized.has(anyYear))normalized.set(anyYear,movie);}
 const used=new Set(),movies=[],missingMovies=[];for(const [title,year] of group.movies){const key=normalize(title)+'|'+year,aliases=FILM_TITLE_ALIASES[key]||[];let movie=normalized.get(key);if(!movie)for(const alias of aliases){movie=normalized.get(normalize(alias)+'|'+year)||normalized.get(normalize(alias));if(movie)break;}if(!movie)movie=normalized.get(normalize(title));if(!movie){missingMovies.push({title,year});continue;}if(used.has(String(movie._id)))continue;used.add(String(movie._id));movies.push(movie);}
 const data={movies,expectedTotal:group.movies.length,availableCount:movies.length,missingMovies};franchiseCache.set(groupId,{data,expires:Date.now()+CACHE_TTL});return data;
}
async function buildPeopleProfile(groupId,slug) {
  const group=groupById(groupId);
  if(!group)throw new Error('People collection not found');
  const entry=group.people.map(([name,search])=>({name,search,slug:personSlug(name)})).find(item=>item.slug===slug);
  if(!entry)throw new Error('Profile not found in this collection');
  const person=await findPerson(entry);
  if(!person) return {hero:{slug,name:entry.name,portrait:'',movieCount:0,biography:'TMDB profile information is not available yet.'},movies:[]};

  const [creditsData,details] = await Promise.all([
    tmdb('person/'+person.id+'/movie_credits').catch(()=>({cast:[]})),
    tmdb('person/'+person.id).catch(()=>({}))
  ]);
  const credits=Array.isArray(creditsData.cast)?creditsData.cast:[];
  const ids=[...new Set(credits.map(c=>String(c.id||'')).filter(Boolean))];
  const [withIds,legacy] = await Promise.all([
    ids.length?Movie.find({type:'movie',tmdbId:{$in:ids}}).select(FIELDS).lean():[],
    Movie.find({type:'movie',$or:[{tmdbId:''},{tmdbId:null},{tmdbId:{$exists:false}}]}).select(FIELDS).lean()
  ]);
  const idMap=new Map(withIds.map(movie=>[String(movie.tmdbId||''),movie]));
  const legacyMap=new Map();
  for(const movie of legacy){
    const key=normalize(movie.title)+'|'+(Number(movie.year)||'');
    if(!legacyMap.has(key))legacyMap.set(key,movie);
  }
  const seen=new Set(),movies=[];
  for(const credit of credits){
    let movie=idMap.get(String(credit.id||''));
    if(!movie){
      const title=normalize(credit.title||credit.original_title);
      const year=releaseYear(credit.release_date);
      if(title&&year)movie=legacyMap.get(title+'|'+year);
    }
    if(!movie||seen.has(String(movie._id)))continue;
    seen.add(String(movie._id));
    movies.push({...movie,role:String(credit.character||'').trim(),creditOrder:Number.isFinite(Number(credit.order))?Number(credit.order):9999,creditReleaseDate:credit.release_date||''});
  }
  movies.sort((a,b)=>(Number(a.year)||releaseYear(a.creditReleaseDate)||0)-(Number(b.year)||releaseYear(b.creditReleaseDate)||0)||a.title.localeCompare(b.title));
  return {
    hero:{slug,name:entry.name,portrait:imageUrl(person.profile_path),movieCount:movies.length,
      biography:String(details.biography||'').trim(),birthday:String(details.birthday||'').trim(),placeOfBirth:String(details.place_of_birth||'').trim()},
    movies
  };
}

router.get('/groups',(_req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600');
  res.json({regions:REGION_DEFS});
});

router.get('/groups/:groupId',async(req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
  try{
    const groupId=LEGACY_GROUP_ALIASES[req.params.groupId]||req.params.groupId;
    if(groupId==='tfi-heroes'){
      const data=await buildCatalog();
      return res.json({group:{id:groupId,title:'TFI Heroes',label:'Heroes',kind:'people'},
        people:data.heroes,total:data.totalHeroes,peopleWithMovies:data.heroesWithMovies,totalMatchedMovieCards:data.totalMatchedMovieCards});
    }
    const group=groupById(groupId);
    if(!group)return res.status(404).json({message:'Collection group not found'});
    if(group.kind==='films'){
      const data=await getFranchiseMovies(groupId);
      return res.json({group:{id:groupId,title:group.title,label:group.label,kind:'films'},movies:data.movies,total:data.availableCount,expectedTotal:data.expectedTotal,availableCount:data.availableCount,missingMovies:data.missingMovies});
    }
    const data=await getGroupPeople(groupId);
    return res.json({group:{id:groupId,title:group.title,label:group.label,kind:'people'},...data,total:data.people.length});
  }catch(error){
    if(process.env.NODE_ENV!=='production')console.error('[collections/groups]',req.params.groupId,error.message);
    res.status(500).json({message:'Unable to load this collection right now.'});
  }
});

router.get('/groups/:groupId/profile/:slug',async(req,res)=>{
  res.setHeader('Cache-Control','public, max-age=300, s-maxage=600, stale-while-revalidate=3600');
  try{
    const groupId=LEGACY_GROUP_ALIASES[req.params.groupId]||req.params.groupId;
    const data=await buildPeopleProfile(groupId,req.params.slug);
    res.json(data);
  }catch(error){
    if(process.env.NODE_ENV!=='production')console.error('[collections/profile]',req.params.groupId,req.params.slug,error.message);
    res.status(404).json({message:'Unable to load this artist profile in this collection.'});
  }
});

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
