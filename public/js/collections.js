(() => {
'use strict';
const $=id=>document.getElementById(id);
const FILMOGRAPHY_PAGE_SIZE=24;
const state={heroes:[],movies:[],sort:'featured',visibleMovies:FILMOGRAPHY_PAGE_SIZE};
const initials=name=>String(name||'?').trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase();
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
async function api(url){
  const response=await fetch(url,{headers:{Accept:'application/json'}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.message||('Request failed ('+response.status+')'));
  return data;
}
function notice(element,message){if(element){element.innerHTML='<div class="collections-empty"><strong>'+escapeHtml(message)+'</strong></div>';element.setAttribute('aria-busy','false');}}
function renderHeroes(){
  const query=($('heroSearch').value||'').trim().toLowerCase();
  let items=state.heroes.filter(hero=>String(hero.name||'').toLowerCase().includes(query));
  if(state.sort==='name')items=[...items].sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
  if(state.sort==='movies')items=[...items].sort((a,b)=>(Number(b.movieCount)||0)-(Number(a.movieCount)||0)||String(a.name||'').localeCompare(String(b.name||'')));

  const grid=$('heroCollectionGrid');
  $('heroResultCount').textContent=String(items.length).padStart(2,'0');
  $('heroSearchClear').hidden=!query;
  if(!items.length){
    grid.innerHTML='<div class="collections-empty"><span class="empty-index">00 / NO MATCH</span><strong>No stars found.</strong><p>Try another name or clear your search.</p><button type="button" class="empty-reset" id="emptySearchReset">Clear search</button></div>';
    grid.setAttribute('aria-busy','false');
    $('emptySearchReset')?.addEventListener('click',()=>{$('heroSearch').value='';renderHeroes();$('heroSearch').focus();});
    return;
  }

  grid.innerHTML=items.map((hero,index)=>{
    const name=escapeHtml(hero.name||'Unknown artist');
    const slug=String(hero.slug||'');
    const photo=String(hero.portrait||'');
    const count=Number(hero.movieCount)||0;
    const countLabel=count+' '+(count===1?'FILM':'FILMS');
    const placeholder='<div class="hero-card-placeholder" aria-hidden="true">'+escapeHtml(initials(hero.name))+'</div>';
    const image=photo
      ?'<img class="hero-card-image" src="'+escapeHtml(photo)+'" alt="'+name+'" loading="'+(index<4?'eager':'lazy')+'" decoding="async" fetchpriority="'+(index<2?'high':'low')+'" onerror="this.remove()">'
      :'';
    const href='/collections.html?hero='+encodeURIComponent(slug);
    const ordinal=String(index+1).padStart(2,'0');
    return '<a class="hero-collection-card" data-hero-slug="'+escapeHtml(slug)+'" href="'+href+'" aria-label="Explore '+name+' filmography" style="--card-index:'+Math.min(index,12)+'">'+
      '<div class="hero-card-media">'+placeholder+image+
        '<span class="hero-card-index">'+ordinal+'</span>'+
        '<span class="hero-card-total">'+countLabel+'</span>'+
        '<span class="hero-card-cta"><span>Explore films</span><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"></path></svg></span>'+
      '</div>'+
      '<div class="hero-card-info">'+
        '<span class="hero-card-kicker">TELUGU CINEMA</span>'+
        '<h3>'+name+'</h3>'+
        '<div class="hero-card-meta"><span>FILMOGRAPHY</span><span>'+count+' TITLES</span></div>'+
      '</div></a>';
  }).join('');
  grid.setAttribute('aria-busy','false');
}
function renderStats(data){
  $('collectionsStats').innerHTML='<div><strong>'+(data.totalHeroes||18)+'</strong><span>HEROES</span></div><i></i><div><strong>'+
    (data.totalMatchedMovieCards||0)+'</strong><span>FILMS IN LIBRARY</span></div>';
  $('collectionsNote').textContent=(data.heroesWithMovies||0)+' of '+(data.totalHeroes||18)+
    ' heroes currently have matching movie cards in the XLOOP database. No new movie records are created by this collection.';
}
async function loadHeroIndex(){
  try{
    const data=await api('/api/collections/heroes');
    state.heroes=Array.isArray(data.heroes)?data.heroes:[];
    renderStats(data);renderHeroes();
  }catch(error){notice($('heroCollectionGrid'),error.message+'. Please refresh and try again.');}
}
function populateFilters(movies){
  const years=[...new Set(movies.map(m=>Number(m.year)).filter(Boolean))].sort((a,b)=>b-a);
  const genres=[...new Set(movies.flatMap(m=>Array.isArray(m.genre)?m.genre:[]).filter(Boolean))].sort();
  $('filmYear').innerHTML='<option value="">All years</option>'+years.map(y=>'<option value="'+y+'">'+y+'</option>').join('');
  $('filmGenre').innerHTML='<option value="">All genres</option>'+genres.map(g=>'<option value="'+g+'">'+g+'</option>').join('');
}
function renderFilmography(){
  const query=$('filmSearch').value.trim().toLowerCase(),year=$('filmYear').value;
  const genre=$('filmGenre').value,quality=$('filmQuality').value.toLowerCase(),sort=$('filmSort').value;
  let movies=state.movies.filter(m=>{
    const text=(m.title||'')+' '+(m.year||'')+' '+(m.genre||[]).join(' ');
    return (!query||text.toLowerCase().includes(query))&&(!year||String(m.year||'')===year)&&
      (!genre||(m.genre||[]).includes(genre))&&(!quality||String(m.quality||'').toLowerCase()===quality);
  });
  movies.sort((a,b)=>{
    if(sort==='oldest')return (Number(a.year)||0)-(Number(b.year)||0);
    if(sort==='rating')return (Number(b.rating)||0)-(Number(a.rating)||0);
    if(sort==='title')return String(a.title).localeCompare(String(b.title));
    return (Number(b.year)||0)-(Number(a.year)||0);
  });
  const visibleMovies=movies.slice(0,state.visibleMovies);
  $('filmographyCount').textContent=movies.length+' '+(movies.length===1?'movie':'movies');
  $('filmographySub').textContent=state.movies.length+' existing XLOOP movie cards matched to this hero’s TMDB cast credits.';
  $('filmographyEmpty').hidden=movies.length>0;
  $('filmographyGrid').innerHTML=visibleMovies.map((movie,index)=>typeof window.createCard==='function'
    ?window.createCard(movie,'movie',index)
    :'<a class="card" href="/watch.html?id='+movie._id+'&type=movie"><img class="card-img" src="'+(movie.poster||'')+'" alt=""><div class="card-info"><div class="card-title">'+movie.title+'</div><div class="card-sub">'+(movie.year||'')+' • Movie</div></div></a>'
  ).join('');
  Array.from($('filmographyGrid').children).forEach((card,index)=>{
    const role=visibleMovies[index]&&visibleMovies[index].role;
    const info=card.querySelector('.card-info');
    if(role&&info){const line=document.createElement('div');line.className='film-credit-role';line.textContent='Role: '+role;info.appendChild(line);}
  });
  const loadMoreWrap=$('filmographyLoadMoreWrap');
  const loadMoreButton=$('filmographyLoadMore');
  const remaining=movies.length-visibleMovies.length;
  if(loadMoreWrap)loadMoreWrap.hidden=remaining<=0;
  if(loadMoreButton&&remaining>0)loadMoreButton.textContent='Load '+Math.min(FILMOGRAPHY_PAGE_SIZE,remaining)+' more movies · '+remaining+' remaining';
  if(typeof window.activateLazyImages==='function')window.activateLazyImages();
}
async function loadProfile(slug){
  state.visibleMovies=FILMOGRAPHY_PAGE_SIZE;
  $('heroIndexView').hidden=true;$('heroProfileView').hidden=false;$('collectionDiscoveryHero').hidden=true;
  $('profileName').textContent='Loading...';$('profileBio').textContent='Loading biography and filmography...';
  $('filmographyGrid').innerHTML='<div class="collections-loading"><span></span><span></span><span></span></div>';
  try{
    const data=await api('/api/collections/heroes/'+encodeURIComponent(slug));
    const hero=data.hero||{};state.movies=Array.isArray(data.movies)?data.movies:[];
    $('profileName').textContent=hero.name||'Hero';
    $('profileBannerImage').setAttribute('aria-label',(hero.name||'Actor')+' portrait');
    $('profileBio').textContent=hero.biography||'A biography is not available from TMDB yet. Explore the movie titles already available in the XLOOP library.';
    $('profileBannerImage').style.backgroundImage=hero.portrait?'url("'+hero.portrait+'")':'none';
    const facts=[(hero.movieCount||state.movies.length)+' XLOOP movies'];
    if(hero.birthday)facts.push('Born '+hero.birthday);
    if(hero.placeOfBirth)facts.push(hero.placeOfBirth);
    $('profileFacts').innerHTML=facts.map(x=>'<span>'+x+'</span>').join('');
    $('filmSearch').value='';$('filmYear').value='';$('filmGenre').value='';$('filmQuality').value='';$('filmSort').value='newest';
    populateFilters(state.movies);renderFilmography();
    document.title=(hero.name||'Hero')+' Filmography — XLOOP';
    window.scrollTo({top:0,behavior:'smooth'});
  }catch(error){
    $('profileName').textContent='Unable to load profile';$('profileBio').textContent=error.message;
    $('filmographyGrid').innerHTML='';$('filmographyEmpty').hidden=false;
  }
}
function backToHeroes(){
  history.pushState({},'','/collections.html');
  $('heroProfileView').hidden=true;$('heroIndexView').hidden=false;$('collectionDiscoveryHero').hidden=false;
  document.title='Telugu Stars — XLOOP Collections';window.scrollTo({top:0,behavior:'smooth'});
}
function bind(){
  $('heroSearch').addEventListener('input',renderHeroes);
  const searchForm=$('heroSearchForm');
  if(searchForm)searchForm.addEventListener('submit',event=>{event.preventDefault();renderHeroes();$('heroSearch').blur();});
  $('heroSearchClear').addEventListener('click',()=>{$('heroSearch').value='';renderHeroes();$('heroSearch').focus();});
  document.querySelectorAll('.sort-pill').forEach(button=>button.addEventListener('click',()=>{
    state.sort=button.dataset.sort;
    document.querySelectorAll('.sort-pill').forEach(item=>{const active=item===button;item.classList.toggle('active',active);item.setAttribute('aria-pressed',active?'true':'false');});
    renderHeroes();
  }));
  ['filmSearch','filmYear','filmGenre','filmQuality','filmSort'].forEach(id=>$(id).addEventListener(id==='filmSearch'?'input':'change',()=>{state.visibleMovies=FILMOGRAPHY_PAGE_SIZE;renderFilmography();}));
  $('filmographyLoadMore')?.addEventListener('click',()=>{state.visibleMovies+=FILMOGRAPHY_PAGE_SIZE;renderFilmography();});
  $('profileBack').addEventListener('click',backToHeroes);
  document.addEventListener('keydown',event=>{
    if(event.key==='/'&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)&&$('heroProfileView').hidden){event.preventDefault();$('heroSearch').focus();}
    if(event.key==='Escape'&&!$('heroProfileView').hidden)backToHeroes();
  });
  window.addEventListener('popstate',()=>{
    const slug=new URLSearchParams(location.search).get('hero');
    if(slug)loadProfile(slug);else{$('heroProfileView').hidden=true;$('heroIndexView').hidden=false;$('collectionDiscoveryHero').hidden=false;document.title='Telugu Stars — XLOOP Collections';}
  });
}
document.addEventListener('DOMContentLoaded',()=>{
  bind();
  const slug=new URLSearchParams(location.search).get('hero');
  if(slug)loadProfile(slug);else loadHeroIndex();
});
})();