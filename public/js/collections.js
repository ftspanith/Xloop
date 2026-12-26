(() => {
'use strict';
const $=id=>document.getElementById(id);
const FILMOGRAPHY_PAGE_SIZE=24;
const state={regions:[],groupInfo:null,groupId:'tfi-heroes',regionId:'tfi',heroes:[],movies:[],missingMovies:[],expectedMovieCount:0,kind:'people',sort:'featured',visibleMovies:FILMOGRAPHY_PAGE_SIZE};
let cardRevealObserver=null;
function observeScrollCards(container,selector){
  if(!container)return;
  if(cardRevealObserver){cardRevealObserver.disconnect();cardRevealObserver=null;}
  const cards=container.querySelectorAll(selector);
  if(!cards.length)return;
  const reduceMotion=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(reduceMotion||!('IntersectionObserver' in window)){
    cards.forEach(card=>card.classList.add('is-visible'));
    return;
  }
  cardRevealObserver=new IntersectionObserver((entries,observer)=>{
    entries.forEach(entry=>{
      if(!entry.isIntersecting)return;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    });
  },{root:null,rootMargin:'0px 0px 72px 0px',threshold:0.08});
  const variants=[
    {name:'side-left',x:-26,y:7,scale:.985},
    {name:'side-right',x:26,y:7,scale:.985},
    {name:'slow-up',x:0,y:21,scale:.975},
    {name:'soft-fade',x:0,y:12,scale:.992}
  ];
  cards.forEach((card,index)=>{
    const motion=variants[index%variants.length];
    card.style.setProperty('--reveal-index',String(Math.min(index,8)));
    card.style.setProperty('--xloop-card-from-x',motion.x+'px');
    card.style.setProperty('--xloop-card-from-y',motion.y+'px');
    card.style.setProperty('--xloop-card-from-scale',String(motion.scale));
    card.style.setProperty('--xloop-card-delay',(index%6)*62+'ms');
    card.dataset.xloopReveal=motion.name;
    cardRevealObserver.observe(card);
  });
}
const initials=name=>String(name||'?').trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase();
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
async function api(url){
  const controller=new AbortController();
  // Collections may need up to 90s for cold TMDB lookups.
  const timeout=setTimeout(()=>controller.abort(),85000);
  try{
    const response=await fetch(url,{headers:{Accept:'application/json'},signal:controller.signal});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.message||('Request failed ('+response.status+')'));
    return data;
  }catch(error){
    if(error&&error.name==='AbortError')throw new Error('This collection is taking too long to load. The server may be busy; please retry.');
    throw error;
  }finally{clearTimeout(timeout);}
}
function notice(element,message){
  if(!element)return;
  element.innerHTML='<div class="collections-empty"><strong>'+escapeHtml(message)+'</strong><p>Check your connection and try again.</p><button type="button" class="empty-reset" data-collections-retry>Try again</button></div>';
  element.setAttribute('aria-busy','false');
}
function currentRegion(){return state.regions.find(region=>region.id===state.regionId)||state.regions[0]||null;}
function currentGroup(){return currentRegion()?.groups?.find(group=>group.id===state.groupId)||null;}
function syncCollectionUrl(){
  const params=new URLSearchParams();
  if(state.regionId!=='tfi')params.set('region',state.regionId);
  if(state.groupId!=='tfi-heroes')params.set('group',state.groupId);
  const suffix=params.toString();
  history.replaceState({},'','/collections.html'+(suffix?'?'+suffix:''));
}
function renderRegionTabs(){
  $('collectionRegionTabs').innerHTML=state.regions.map(region=>{
    const active=region.id===state.regionId;
    return '<button class="collection-region-tab'+(active?' active':'')+'" type="button" role="tab" aria-selected="'+active+'" data-region="'+escapeHtml(region.id)+'"><span>'+escapeHtml(region.label)+'</span><small>'+region.groups.length+' SETS</small></button>';
  }).join('');
}
function renderGroupTabs(){
  const region=currentRegion();
  $('collectionGroupTabs').innerHTML=region?region.groups.map((group,index)=>{
    const active=group.id===state.groupId;
    return '<button class="collection-group-tab'+(active?' active':'')+'" type="button" aria-pressed="'+active+'" data-group="'+escapeHtml(group.id)+'"><span class="group-tab-index">'+String(index+1).padStart(2,'0')+'</span><span>'+escapeHtml(group.label)+'</span></button>';
  }).join(''):'';
}
function updateCollectionHeading(group){
  $('heroIndexHeading').textContent=group?.title||'Meet the stars';
  $('heroIndexSubtitle').textContent=group?.kind==='films'?'Titles already available in the XLOOP library. Select a poster to open its page.':'Choose a face. Follow the films.';
  $('heroSearch').placeholder=group?.kind==='films'?'Search collection films...':'Find an actor or actress...';
  $('collectionDiscoveryHero').querySelector('.collection-eyebrow span:nth-child(4)').textContent=group?.title||'INDIAN & GLOBAL CINEMA';
  $('collectionsNote').textContent=group?.kind==='films'
    ?'Only titles already present in the XLOOP movie library are displayed.'
    :'Artist profiles are matched with TMDB; filmography cards appear only when the movie exists in XLOOP.';
}
function renderStats(total,matched,matchedLabel){
  const label=state.kind==='films'?'FILMS':'PROFILES';
  const matchedValue=matched==null?'—':String(matched);
  $('collectionsStats').innerHTML='<div><strong>'+Number(total||0)+'</strong><span>'+label+'</span></div><i></i><div><strong>'+escapeHtml(matchedValue)+'</strong><span>'+escapeHtml(matchedLabel||'IN XLOOP')+'</span></div>';
}
function renderPeople(){
  const query=($('heroSearch').value||'').trim().toLowerCase();
  let items=state.heroes.filter(person=>String(person.name||'').toLowerCase().includes(query));
  if(state.sort==='name')items=[...items].sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
  if(state.sort==='movies')items=[...items].sort((a,b)=>(Number(b.movieCount)||0)-(Number(a.movieCount)||0)||String(a.name||'').localeCompare(String(b.name||'')));
  const grid=$('heroCollectionGrid');
  $('heroResultCount').textContent=String(items.length).padStart(2,'0');
  $('heroSearchClear').hidden=!query;
  grid.classList.remove('franchise-grid');
  if(!items.length){
    grid.innerHTML='<div class="collections-empty"><span class="empty-index">00 / NO MATCH</span><strong>No stars found.</strong><p>Try another name or clear your search.</p><button type="button" class="empty-reset" id="emptySearchReset">Clear search</button></div>';
    grid.setAttribute('aria-busy','false');
    $('emptySearchReset')?.addEventListener('click',()=>{$('heroSearch').value='';renderPeople();$('heroSearch').focus();});
    return;
  }
  const group=currentGroup();
  grid.innerHTML=items.map((person,index)=>{
    const name=escapeHtml(person.name||'Unknown artist'),slug=String(person.slug||''),photo=String(person.portrait||'');
    const count=Number(person.movieCount)||0;
    const placeholder='<div class="hero-card-placeholder" aria-hidden="true">'+escapeHtml(initials(person.name))+'</div>';
    const image=photo?'<img class="hero-card-image" src="'+escapeHtml(photo)+'" alt="'+name+'" loading="'+(index<4?'eager':'lazy')+'" decoding="async" fetchpriority="'+(index<2?'high':'low')+'" onerror="this.remove()">':'';
    const href='/collections.html?hero='+encodeURIComponent(slug)+'&region='+encodeURIComponent(state.regionId)+'&group='+encodeURIComponent(state.groupId);
    const countLabel=count?count+' '+(count===1?'film':'films')+' in XLOOP':'No matched films yet';
    return '<a class="hero-collection-card" data-hero-slug="'+escapeHtml(slug)+'" data-group-id="'+escapeHtml(state.groupId)+'" href="'+href+'" aria-label="Explore '+name+' filmography" style="--card-index:'+Math.min(index,12)+'">'+
      '<div class="hero-card-media">'+placeholder+image+'</div>'+
      '<div class="hero-card-info"><h3>'+name+'</h3><div class="hero-card-meta"><span>'+escapeHtml(countLabel)+'</span><span class="hero-card-link">View films <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14m-7-7 7 7-7 7"></path></svg></span></div></div></a>';
  }).join('');
  observeScrollCards(grid,'.hero-collection-card');
  grid.setAttribute('aria-busy','false');
}
function renderMovieCollection(){
  const query=($('heroSearch').value||'').trim().toLowerCase();
  let items=state.movies.filter(movie=>String(movie.title||'').toLowerCase().includes(query));
  if(state.sort==='name')items=[...items].sort((a,b)=>String(a.title||'').localeCompare(String(b.title||'')));
  else if(state.sort==='movies')items=[...items].sort((a,b)=>(Number(b.year)||0)-(Number(a.year)||0));
  const grid=$('heroCollectionGrid');
  $('heroResultCount').textContent=String(items.length).padStart(2,'0');
  $('heroSearchClear').hidden=!query;
  grid.classList.add('franchise-grid');
  if(!items.length){
    const missing=state.missingMovies.length?'<p class="collection-missing-note">Not in the XLOOP library yet: '+state.missingMovies.map(item=>escapeHtml(item.title)+(item.year?' ('+item.year+')':'')).join(' · ')+'</p>':'';
    grid.innerHTML='<div class="collections-empty"><span class="empty-index">XLOOP LIBRARY</span><strong>No matching films yet.</strong><p>These collections show only movies already available in XLOOP. No placeholder movie records are created.</p>'+missing+'</div>';
    grid.setAttribute('aria-busy','false');return;
  }
  grid.innerHTML=items.map((movie,index)=>typeof window.createCard==='function'
    ?window.createCard(movie,movie.type||'movie',index)
    :'<a class="card" href="/watch.html?id='+encodeURIComponent(movie._id)+'&type=movie"><img class="card-img" src="'+escapeHtml(movie.poster||movie.posterFallback||'')+'" alt=""><div class="card-info"><div class="card-title">'+escapeHtml(movie.title)+'</div><div class="card-sub">'+escapeHtml(movie.year||'')+'</div></div></a>'
  ).join('');
  observeScrollCards(grid,'.card');
  grid.setAttribute('aria-busy','false');
  if(typeof window.activateLazyImages==='function')window.activateLazyImages(grid);
}
function renderCurrentGroup(){if(state.kind==='films')renderMovieCollection();else renderPeople();}
async function loadGroup(groupId,{updateUrl=true}={}){
  const group=currentRegion()?.groups?.find(item=>item.id===groupId);if(!group)return;
  state.groupId=groupId;state.kind=group.kind||'people';state.sort='featured';$('heroSearch').value='';
  document.querySelectorAll('.sort-pill').forEach(button=>{const active=button.dataset.sort==='featured';button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  renderGroupTabs();updateCollectionHeading(group);
  const loadingGrid=$('heroCollectionGrid');
  loadingGrid.classList.toggle('franchise-grid',state.kind==='films');
  if(state.kind==='people'){
    loadingGrid.innerHTML=Array.from({length:6},()=>'<div class="hero-card-skeleton" aria-hidden="true"><span class="hero-skeleton-portrait"></span><span class="hero-skeleton-line"></span><span class="hero-skeleton-line short"></span></div>').join('');
  }else if(typeof window.showCardSkeletons==='function'){
    window.showCardSkeletons(loadingGrid,6);
  }else{
    loadingGrid.innerHTML='<div class="collections-loading"><span></span><span></span><span></span></div>';
  }
  loadingGrid.setAttribute('aria-busy','true');if(updateUrl)syncCollectionUrl();
  try{
    const data=await api('/api/collections/groups/'+encodeURIComponent(groupId));state.groupInfo=data.group||group;
    if(state.kind==='films'){
      state.movies=Array.isArray(data.movies)?data.movies:[];state.missingMovies=Array.isArray(data.missingMovies)?data.missingMovies:[];
      state.expectedMovieCount=Number(data.expectedTotal??data.total??state.movies.length);
      renderStats(state.expectedMovieCount,Number(data.availableCount??state.movies.length),'AVAILABLE IN XLOOP');
      $('collectionsNote').textContent=state.missingMovies.length?state.movies.length+' of '+state.expectedMovieCount+' planned titles are in XLOOP. Missing: '+state.missingMovies.map(item=>item.title+(item.year?' ('+item.year+')':'')).join(' · ')+'.':'All '+state.movies.length+' planned titles are available in XLOOP.';
      renderMovieCollection();
    }else{
      state.heroes=Array.isArray(data.people)?data.people:Array.isArray(data.heroes)?data.heroes:[];
      const peopleWithMovies=Number(data.peopleWithMovies??state.heroes.filter(item=>Number(item.movieCount)>0).length);
      renderStats(data.total??state.heroes.length,peopleWithMovies,'WITH XLOOP FILMS');
      $('collectionsNote').textContent=peopleWithMovies+' of '+state.heroes.length+' profiles have matching films in XLOOP. Other profiles stay visible and can show more titles as the library grows.';
      renderPeople();
    }
  }catch(error){notice($('heroCollectionGrid'),error.message+'. Please refresh and try again.');}
}
async function loadCatalog(){
  try{
    const data=await api('/api/collections/groups');state.regions=Array.isArray(data.regions)?data.regions:[];
    if(!state.regions.length)throw new Error('No collection regions are configured');
    const params=new URLSearchParams(location.search),requestedGroup=params.get('group'),requestedRegion=params.get('region');
    const ownerRegion=state.regions.find(region=>region.groups.some(group=>group.id===requestedGroup));
    const foundRegion=state.regions.find(region=>region.id===requestedRegion)||ownerRegion;state.regionId=foundRegion?foundRegion.id:'tfi';
    const region=currentRegion(),groupExists=region.groups.some(group=>group.id===requestedGroup);
    state.groupId=groupExists?requestedGroup:(region.groups[0]?.id||'tfi-heroes');
    renderRegionTabs();await loadGroup(state.groupId,{updateUrl:false});
  }catch(error){notice($('heroCollectionGrid'),error.message+'. Please refresh and try again.');}
}
function populateFilters(movies){
  const years=[...new Set(movies.map(movie=>Number(movie.year)).filter(Boolean))].sort((a,b)=>b-a);
  const genres=[...new Set(movies.flatMap(movie=>Array.isArray(movie.genre)?movie.genre:[]).filter(Boolean))].sort();
  $('filmYear').innerHTML='<option value="">All years</option>'+years.map(year=>'<option value="'+year+'">'+year+'</option>').join('');
  $('filmGenre').innerHTML='<option value="">All genres</option>'+genres.map(genre=>'<option value="'+escapeHtml(genre)+'">'+escapeHtml(genre)+'</option>').join('');
}
function renderFilmography(){
  const query=$('filmSearch').value.trim().toLowerCase(),year=$('filmYear').value,genre=$('filmGenre').value;
  const quality=$('filmQuality').value.toLowerCase(),sort=$('filmSort').value;
  let movies=state.movies.filter(movie=>{
    const text=(movie.title||'')+' '+(movie.year||'')+' '+(movie.genre||[]).join(' ');
    return (!query||text.toLowerCase().includes(query))&&(!year||String(movie.year||'')===year)&&(!genre||(movie.genre||[]).includes(genre))&&(!quality||String(movie.quality||'').toLowerCase()===quality);
  });
  movies.sort((a,b)=>{
    if(sort==='oldest')return (Number(a.year)||0)-(Number(b.year)||0);
    if(sort==='rating')return (Number(b.rating)||0)-(Number(a.rating)||0);
    if(sort==='title')return String(a.title).localeCompare(String(b.title));
    return (Number(b.year)||0)-(Number(a.year)||0);
  });
  const visibleMovies=movies.slice(0,state.visibleMovies);
  $('filmographyCount').textContent=movies.length+' '+(movies.length===1?'movie':'movies');
  $('filmographySub').textContent=state.movies.length+' existing XLOOP movie cards matched to this collection.';
  $('filmographyEmpty').hidden=movies.length>0;
  $('filmographyGrid').innerHTML=visibleMovies.map((movie,index)=>typeof window.createCard==='function'
    ?window.createCard(movie,'movie',index)
    :'<a class="card" href="/watch.html?id='+encodeURIComponent(movie._id)+'&type=movie"><img class="card-img" src="'+escapeHtml(movie.poster||'')+'" alt=""><div class="card-info"><div class="card-title">'+escapeHtml(movie.title)+'</div><div class="card-sub">'+escapeHtml(movie.year||'')+' • Movie</div></div></a>'
  ).join('');
  Array.from($('filmographyGrid').children).forEach((card,index)=>{
    const role=visibleMovies[index]&&visibleMovies[index].role,info=card.querySelector('.card-info');
    if(role&&info){const line=document.createElement('div');line.className='film-credit-role';line.textContent='Role: '+role;info.appendChild(line);}
  });
  const wrap=$('filmographyLoadMoreWrap'),button=$('filmographyLoadMore'),remaining=movies.length-visibleMovies.length;
  if(wrap)wrap.hidden=remaining<=0;
  if(button&&remaining>0)button.textContent='Load '+Math.min(FILMOGRAPHY_PAGE_SIZE,remaining)+' more movies · '+remaining+' remaining';
  observeScrollCards($('filmographyGrid'),'.card');
  if(typeof window.activateLazyImages==='function')window.activateLazyImages($('filmographyGrid'));
}
async function loadProfile(slug,groupId=state.groupId,{pushHistory=false}={}){
  state.visibleMovies=FILMOGRAPHY_PAGE_SIZE;state.groupId=groupId||'tfi-heroes';
  document.body.classList.add('profile-open');
  $('heroIndexView').hidden=true;$('heroProfileView').hidden=false;$('collectionDiscoveryHero').hidden=true;$('collectionNavigation').hidden=true;
  $('profileName').textContent='Loading...';$('profileBio').textContent='Loading biography and filmography...';
  $('filmographyGrid').innerHTML='<div class="collections-loading"><span></span><span></span><span></span></div>';
  if(pushHistory){const params=new URLSearchParams({hero:slug,region:state.regionId});if(state.groupId!=='tfi-heroes')params.set('group',state.groupId);history.pushState({},'','/collections.html?'+params.toString());}
  try{
    const endpoint=state.groupId==='tfi-heroes'?'/api/collections/heroes/'+encodeURIComponent(slug):'/api/collections/groups/'+encodeURIComponent(state.groupId)+'/profile/'+encodeURIComponent(slug);
    const data=await api(endpoint),hero=data.hero||{};state.movies=Array.isArray(data.movies)?data.movies:[];
    $('profileName').textContent=hero.name||'Artist';$('profileBannerImage').setAttribute('aria-label',(hero.name||'Artist')+' portrait');
    $('profileBio').textContent=hero.biography||'A biography is not available yet. Explore the movie titles already available in the XLOOP library.';
    $('profileBannerImage').style.backgroundImage=hero.portrait?'url("'+hero.portrait+'")':'none';
    const facts=[(hero.movieCount??state.movies.length)+' XLOOP movies'];if(hero.birthday)facts.push('Born '+hero.birthday);if(hero.placeOfBirth)facts.push(hero.placeOfBirth);
    $('profileFacts').innerHTML=facts.map(value=>'<span>'+escapeHtml(value)+'</span>').join('');
    $('filmSearch').value='';$('filmYear').value='';$('filmGenre').value='';$('filmQuality').value='';$('filmSort').value='newest';
    populateFilters(state.movies);renderFilmography();$('profileBack').querySelector('span').textContent='Back to '+(currentRegion()?.label||'collections');
    document.title=(hero.name||'Artist')+' Filmography — XLOOP';window.scrollTo({top:0,behavior:'smooth'});
  }catch(error){$('profileName').textContent='Unable to load profile';$('profileBio').textContent=error.message;$('filmographyGrid').innerHTML='';$('filmographyEmpty').hidden=false;}
}
function backToCollections({pushHistory=true}={}){
  if(pushHistory){const params=new URLSearchParams();if(state.regionId!=='tfi')params.set('region',state.regionId);if(state.groupId!=='tfi-heroes')params.set('group',state.groupId);history.pushState({},'','/collections.html'+(params.toString()?'?'+params.toString():''));}
  $('heroProfileView').hidden=true;$('heroIndexView').hidden=false;$('collectionDiscoveryHero').hidden=false;$('collectionNavigation').hidden=false;
  document.body.classList.remove('profile-open');
  document.title='XLOOP Collections — Indian & Global Cinema';window.scrollTo({top:0,behavior:'smooth'});
}
function bind(){
  $('heroSearch').addEventListener('input',renderCurrentGroup);
  $('heroSearchForm').addEventListener('submit',event=>{event.preventDefault();renderCurrentGroup();$('heroSearch').blur();});
  $('heroSearchClear').addEventListener('click',()=>{$('heroSearch').value='';renderCurrentGroup();$('heroSearch').focus();});
  $('collectionRegionTabs').addEventListener('click',event=>{
    const button=event.target.closest('[data-region]');if(!button)return;
    const region=state.regions.find(item=>item.id===button.dataset.region);if(!region)return;
    state.regionId=region.id;state.groupId=region.groups[0]?.id||'';renderRegionTabs();loadGroup(state.groupId);
  });
  $('collectionGroupTabs').addEventListener('click',event=>{const button=event.target.closest('[data-group]');if(button)loadGroup(button.dataset.group);});
  $('heroCollectionGrid').addEventListener('click',event=>{
    const retry=event.target.closest('[data-collections-retry]');
    if(retry){event.preventDefault();loadCatalog();return;}
    const card=event.target.closest('a[data-hero-slug]');if(!card)return;
    event.preventDefault();loadProfile(card.dataset.heroSlug,card.dataset.groupId||state.groupId,{pushHistory:true});
  });
  document.querySelectorAll('.sort-pill').forEach(button=>button.addEventListener('click',()=>{
    state.sort=button.dataset.sort;document.querySelectorAll('.sort-pill').forEach(item=>{const active=item===button;item.classList.toggle('active',active);item.setAttribute('aria-pressed',String(active));});renderCurrentGroup();
  }));
  ['filmSearch','filmYear','filmGenre','filmQuality','filmSort'].forEach(id=>$(id).addEventListener(id==='filmSearch'?'input':'change',()=>{state.visibleMovies=FILMOGRAPHY_PAGE_SIZE;renderFilmography();}));
  $('filmographyLoadMore')?.addEventListener('click',()=>{state.visibleMovies+=FILMOGRAPHY_PAGE_SIZE;renderFilmography();});
  $('profileBack').addEventListener('click',()=>backToCollections());
  // The dock stays out of the way while browsing; it returns when scrolling up.
  let lastScrollY=window.scrollY;
  window.addEventListener('scroll',()=>{
    const dock=document.querySelector('.mobile-dock');
    if(!dock||window.matchMedia('(min-width: 681px)').matches)return;
    const nextY=window.scrollY;
    if(nextY<90||nextY<lastScrollY-6)dock.classList.remove('collections-dock-hidden');
    else if(nextY>lastScrollY+6)dock.classList.add('collections-dock-hidden');
    lastScrollY=nextY;
  },{passive:true});
  document.addEventListener('keydown',event=>{
    if(event.key==='/'&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)&&$('heroProfileView').hidden){event.preventDefault();$('heroSearch').focus();}
    if(event.key==='Escape'&&!$('heroProfileView').hidden)backToCollections();
  });
  window.addEventListener('popstate',()=>{
    const params=new URLSearchParams(location.search),slug=params.get('hero');
    if(slug)loadProfile(slug,params.get('group')||'tfi-heroes');
    else{
      const region=params.get('region')||'tfi',group=params.get('group');
      state.regionId=state.regions.some(item=>item.id===region)?region:'tfi';renderRegionTabs();
      const valid=currentRegion()?.groups?.some(item=>item.id===group),nextGroup=valid?group:(currentRegion()?.groups?.[0]?.id||'tfi-heroes');
      $('heroProfileView').hidden=true;$('heroIndexView').hidden=false;$('collectionDiscoveryHero').hidden=false;$('collectionNavigation').hidden=false;
      document.body.classList.remove('profile-open');
      if(nextGroup!==state.groupId)loadGroup(nextGroup,{updateUrl:false});
      document.title='XLOOP Collections — Indian & Global Cinema';
    }
  });
}
document.addEventListener('DOMContentLoaded',()=>{
  bind();loadCatalog().then(()=>{
    const params=new URLSearchParams(location.search),slug=params.get('hero');
    if(slug)loadProfile(slug,params.get('group')||'tfi-heroes');
  });
});
})();