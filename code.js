/// <reference path="./plugin.d.ts" />
/// <reference path="./app.d.ts" />
/// <reference path="./core.d.ts" />

function init() {
    $ui.register((ctx) => {
        const ICON = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 21h18\"/><path d=\"M5 21V8l7-5 7 5v13\"/><path d=\"M9 21v-6h6v6\"/><path d=\"M12 9v.01\"/></svg>"
        const MEDIA_TTL = 7 * 24 * 3600 * 1000
        const FEED_TTL = 12 * 3600 * 1000
        const TOP_LIMIT = 30
        const GAP = 700 // ms between AniList requests

        function load(key, fallback) {
            try {
                const v = $storage.get(key)
                return v === undefined || v === null ? fallback : v
            }
            catch (e) { return fallback }
        }
        let follows = load("follows", { studios: {}, staff: {} })
        if (!follows.studios) follows.studios = {}
        if (!follows.staff) follows.staff = {}
        let prefs = Object.assign({ showOnList: false }, load("prefs", {}))
        let cache = load("cache", {}) // key -> { at, data }
        function saveFollows() { $storage.set("follows", follows) }
        function savePrefs() { $storage.set("prefs", prefs) }
        function saveCache() {
            try { $storage.set("cache", cache) } catch (e) { console.warn("studio-follow: could not save the cache", e) }
        }

        function getToken() {
            try { return String($database.anilist.getToken() || "") }
            catch (e) { return "" }
        }
        function gql(query, variables) {
            const res = $anilist.customQuery({ query: query, variables: variables }, getToken())
            if (res && res.errors && res.errors.length) throw new Error(String(res.errors[0].message))
            return res && res.data ? res.data : res
        }

        // ---------------------------------------------------------------- your list
        function collectionEntries() {
            const out = []
            const col = $anilist.getAnimeCollection(false)
            const lists = col && col.MediaListCollection && col.MediaListCollection.lists ? col.MediaListCollection.lists : []
            for (let i = 0; i < lists.length; i++) {
                const entries = lists[i] && lists[i].entries ? lists[i].entries : []
                for (let j = 0; j < entries.length; j++) if (entries[j] && entries[j].media) out.push(entries[j])
            }
            return out
        }

        function topRated() {
            const rated = collectionEntries().filter((e) => Number(e.score) > 0 && (e.status === "COMPLETED" || e.status === "CURRENT" || e.status === "REPEATING" || e.status === "PAUSED"))
            rated.sort((a, b) => Number(b.score) - Number(a.score))
            const best = Number(rated[0] && rated[0].score) || 0
            // keep the shows rated within 15 points of your best, at least 8
            let cut = rated.filter((e) => Number(e.score) >= best - 15)
            if (cut.length < 8) cut = rated.slice(0, 8)
            return cut.slice(0, TOP_LIMIT).map((e) => ({ id: Number(e.media.id), title: String((e.media.title && (e.media.title.userPreferred || e.media.title.romaji)) || e.media.id), score: Number(e.score) }))
        }

        function onListIds() {
            const set = {}
            collectionEntries().forEach((e) => { set[Number(e.media.id)] = true })
            return set
        }

        // ---------------------------------------------------------------- AniList fetchers
        const MEDIA_FIELDS = "id title{userPreferred} coverImage{large} format status season seasonYear startDate{year month day} meanScore"
        const KEY_ROLE = /^(Director|Original Creator|Series Composition)\b/i

        function fetchMediaBatch(ids) {
            let body = ""
            ids.forEach((id, i) => {
                body += "m" + i + ":Media(id:" + Number(id) + ",type:ANIME){id studios(isMain:true){nodes{id name}} staff(perPage:12,sort:RELEVANCE){edges{role node{id name{full}}}}} "
            })
            const data = gql("query{" + body + "}", {})
            const out = {}
            ids.forEach((id, i) => {
                const m = data && data["m" + i]
                const studios = []
                const staff = []
                if (m) {
                    ;((m.studios && m.studios.nodes) || []).forEach((s) => { if (s) studios.push({ id: Number(s.id), name: String(s.name) }) })
                    ;((m.staff && m.staff.edges) || []).forEach((e) => {
                        if (e && e.node && KEY_ROLE.test(String(e.role || ""))) staff.push({ id: Number(e.node.id), name: String(e.node.name && e.node.name.full), role: String(e.role).replace(/\s*\(.*$/, "") })
                    })
                }
                out[id] = { studios: studios, staff: staff }
            })
            return out
        }

        function slimMedia(n) {
            return {
                id: Number(n.id),
                title: String((n.title && n.title.userPreferred) || "Anime " + n.id),
                cover: String((n.coverImage && n.coverImage.large) || ""),
                format: String(n.format || ""),
                status: String(n.status || ""),
                season: String(n.season || ""),
                year: Number(n.seasonYear || (n.startDate && n.startDate.year) || 0),
                date: n.startDate && n.startDate.year ? [n.startDate.year, n.startDate.month || 0, n.startDate.day || 0] : null,
                score: Number(n.meanScore) || 0,
            }
        }

        function fetchStudio(id) {
            const data = gql("query($id:Int){Studio(id:$id){id name media(sort:START_DATE_DESC,isMain:true,perPage:14){nodes{" + MEDIA_FIELDS + "}}}}", { id: id })
            const s = data && data.Studio
            if (!s) throw new Error("studio not found")
            return { name: String(s.name), media: ((s.media && s.media.nodes) || []).filter(Boolean).map(slimMedia) }
        }

        function fetchStaff(id) {
            const data = gql("query($id:Int){Staff(id:$id){id name{full} staffMedia(type:ANIME,sort:START_DATE_DESC,perPage:16){edges{staffRole node{" + MEDIA_FIELDS + "}}}}}", { id: id })
            const s = data && data.Staff
            if (!s) throw new Error("staff not found")
            const media = []
            ;((s.staffMedia && s.staffMedia.edges) || []).forEach((e) => {
                if (e && e.node && KEY_ROLE.test(String(e.staffRole || ""))) {
                    const m = slimMedia(e.node)
                    m.role = String(e.staffRole).replace(/\s*\(.*$/, "")
                    media.push(m)
                }
            })
            return { name: String(s.name && s.name.full), media: media }
        }

        // ---------------------------------------------------------------- background loader (one request per tick, spaced out)
        let running = false
        let progress = { done: 0, total: 0 }
        let lastError = ""
        const failedAt = {}

        function fresh(key, ttl) {
            const c = cache[key]
            return !!(c && Date.now() - c.at < ttl)
        }

        function buildJobs(top) {
            const jobs = []
            const need = top.map((t) => t.id).filter((id) => !fresh("m:" + id, MEDIA_TTL))
            for (let i = 0; i < need.length; i += 8) {
                const ids = need.slice(i, i + 8)
                jobs.push({ key: "mb:" + ids.join(","), run: () => {
                    const res = fetchMediaBatch(ids)
                    ids.forEach((id) => { cache["m:" + id] = { at: Date.now(), data: res[id] } })
                } })
            }
            Object.keys(follows.studios).forEach((id) => {
                if (!fresh("s:" + id, FEED_TTL)) jobs.push({ key: "s:" + id, run: () => { cache["s:" + id] = { at: Date.now(), data: fetchStudio(Number(id)) } } })
            })
            Object.keys(follows.staff).forEach((id) => {
                if (!fresh("p:" + id, FEED_TTL)) jobs.push({ key: "p:" + id, run: () => { cache["p:" + id] = { at: Date.now(), data: fetchStaff(Number(id)) } } })
            })
            return jobs.filter((j) => !(failedAt[j.key] && Date.now() - failedAt[j.key] < 10 * 60 * 1000))
        }

        function startLoader(force) {
            if (running) return
            if (force) Object.keys(cache).forEach((k) => { if (k.charAt(0) !== "m") delete cache[k] })
            let top = []
            try { top = topRated() }
            catch (e) { lastError = "could not read your list: " + String(e && e.message ? e.message : e) }
            const jobs = buildJobs(top)
            if (!jobs.length) {
                publish()
                return
            }
            running = true
            lastError = ""
            progress = { done: 0, total: jobs.length }
            publish()
            const step = () => {
                const job = jobs.shift()
                if (!job) {
                    running = false
                    saveCache()
                    publish()
                    return
                }
                try {
                    job.run()
                }
                catch (e) {
                    failedAt[job.key] = Date.now()
                    lastError = String(e && e.message ? e.message : e)
                    console.warn("studio-follow: request failed (" + job.key + ")", e)
                }
                progress.done++
                publish()
                ctx.setTimeout(step, GAP)
            }
            ctx.setTimeout(step, 50)
        }

        // ---------------------------------------------------------------- derived data
        function dateKey(m) {
            const d = m.date
            return d ? d[0] * 10000 + d[1] * 100 + d[2] : 99999999
        }

        function compute() {
            let top = []
            try { top = topRated() } catch (e) {}
            const studios = {}
            const staff = {}
            top.forEach((t) => {
                const c = cache["m:" + t.id]
                if (!c || !c.data) return
                ;(c.data.studios || []).forEach((s) => {
                    const o = studios[s.id] || (studios[s.id] = { id: s.id, name: s.name, count: 0, titles: [] })
                    o.count++
                    if (o.titles.length < 3) o.titles.push(t.title)
                })
                ;(c.data.staff || []).forEach((s) => {
                    const o = staff[s.id] || (staff[s.id] = { id: s.id, name: s.name, role: s.role, count: 0, titles: [] })
                    o.count++
                    if (o.titles.length < 3) o.titles.push(t.title)
                })
            })
            const rank = (map, followed) => Object.keys(map).map((k) => map[k]).filter((o) => !followed[o.id]).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 14)

            const onList = onListIds()
            const feed = {}
            const add = (m, source) => {
                if (m.format === "MUSIC") return
                const recent = m.date && m.date[0] >= new Date().getFullYear() - 1
                if (!(m.status === "RELEASING" || m.status === "NOT_YET_RELEASED" || recent)) return
                const o = feed[m.id] || (feed[m.id] = Object.assign({ sources: [], onList: !!onList[m.id] }, m))
                if (o.sources.indexOf(source) < 0) o.sources.push(source)
            }
            Object.keys(follows.studios).forEach((id) => {
                const c = cache["s:" + id]
                if (c && c.data) c.data.media.forEach((m) => add(m, c.data.name))
            })
            Object.keys(follows.staff).forEach((id) => {
                const c = cache["p:" + id]
                if (c && c.data) c.data.media.forEach((m) => add(m, c.data.name + (m.role ? " (" + m.role + ")" : "")))
            })
            const rankStatus = { RELEASING: 0, NOT_YET_RELEASED: 1 }
            let items = Object.keys(feed).map((k) => feed[k])
            const hidden = items.filter((i) => i.onList).length
            if (!prefs.showOnList) items = items.filter((i) => !i.onList)
            items.sort((a, b) => {
                const ra = rankStatus[a.status] === undefined ? 2 : rankStatus[a.status]
                const rb = rankStatus[b.status] === undefined ? 2 : rankStatus[b.status]
                if (ra !== rb) return ra - rb
                return ra === 2 ? dateKey(b) - dateKey(a) : dateKey(a) - dateKey(b)
            })
            const followed = {
                studios: Object.keys(follows.studios).map((id) => ({ id: Number(id), name: follows.studios[id] })),
                staff: Object.keys(follows.staff).map((id) => ({ id: Number(id), name: follows.staff[id] })),
            }
            return {
                items: items,
                hiddenOnList: hidden,
                showOnList: !!prefs.showOnList,
                suggestStudios: rank(studios, follows.studios),
                suggestStaff: rank(staff, follows.staff),
                followed: followed,
                topCount: top.length,
                loading: running,
                progress: progress,
                error: lastError,
                noToken: !getToken(),
            }
        }

        // ---------------------------------------------------------------- page
        const wv = ctx.newWebview({
            slot: "screen",
            fullWidth: true,
            autoHeight: true,
            sidebar: { label: "Studio Follow", icon: ICON },
        })
        const dataState = ctx.state(null)
        wv.channel.sync("sf:data", dataState)
        let seq = 0
        function publish() {
            try {
                const d = compute()
                d.seq = ++seq
                dataState.set(d)
            }
            catch (e) {
                console.warn("studio-follow: could not build the page data", e)
            }
        }

        function html() {
            return "<!doctype html><html><head><meta charset=\"utf-8\"><style>"
                + ":root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;padding:1.25rem 1.5rem 3rem;background:transparent;color:#e4e4e7;font:14px/1.4 Inter,system-ui,sans-serif}"
                + "h1{font-size:1.6rem;margin:0 0 .25rem}h2{font-size:1.05rem;margin:1.4rem 0 .6rem}.sub{color:#a1a1aa;margin-bottom:1rem}"
                + ".tabs{display:flex;gap:.5rem;margin:1rem 0;flex-wrap:wrap;align-items:center}.tab{padding:.45rem .9rem;border-radius:.6rem;background:rgba(255,255,255,.06);cursor:pointer;border:1px solid rgba(255,255,255,.08)}.tab.on{background:#6152df;border-color:#6152df;color:#fff}"
                + ".sp{flex:1}button,label{font:inherit;color:#e4e4e7}button{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);border-radius:.5rem;padding:.35rem .7rem;cursor:pointer}button:hover{background:rgba(255,255,255,.16)}"
                + ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(25rem,1fr));gap:1rem}"
                + ".it{display:flex;gap:.9rem;padding:.7rem;border-radius:.8rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}"
                + ".it img{width:5.2rem;height:7.4rem;object-fit:cover;border-radius:.5rem;flex:none;background:#161616;cursor:pointer}.bd{display:flex;flex-direction:column;gap:.25rem;min-width:0;flex:1}"
                + ".ti{font-weight:600;color:#fff;cursor:pointer;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.ti:hover{text-decoration:underline}.meta{color:#a1a1aa;font-size:.8rem}"
                + ".pill{display:inline-block;padding:.1rem .5rem;border-radius:9999px;font-size:.72rem;font-weight:700;background:rgba(97,82,223,.3);color:#c4b9ff;margin-right:.3rem}.pill.g{background:rgba(34,197,94,.25);color:#86efac}.pill.o{background:rgba(245,158,11,.25);color:#fcd34d}"
                + ".rows{display:flex;flex-direction:column;gap:.5rem;max-width:46rem}.row{display:flex;align-items:center;gap:.8rem;padding:.6rem .8rem;border-radius:.7rem;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07)}.row .nm{font-weight:600;color:#fff}.row .why{color:#a1a1aa;font-size:.8rem}.row .l{flex:1;min-width:0}"
                + ".note{padding:1.5rem 0;color:#a1a1aa}.err{color:#fca5a5}.bar{height:.3rem;background:rgba(255,255,255,.1);border-radius:9999px;overflow:hidden;margin:.5rem 0;max-width:20rem}.bar i{display:block;height:100%;background:#6152df}"
                + "</style></head><body><h1>Studio Follow</h1><div class=\"sub\">New and upcoming anime from the studios and staff behind the shows you rated highest.</div>"
                + "<div class=\"tabs\"><div class=\"tab on\" data-tab=\"feed\" id=\"t1\"></div><div class=\"tab\" data-tab=\"sug\" id=\"t2\"></div><div class=\"tab\" data-tab=\"fol\" id=\"t3\"></div><span class=\"sp\"></span><label id=\"onlistBox\"><input type=\"checkbox\" id=\"onlist\"> Show anime already on my list</label><button id=\"reload\">Refresh</button></div>"
                + "<div id=\"status\"></div><div id=\"out\"><div class=\"note\">Loading...</div></div>"
                + "<script>"
                + "var D=null,tab='feed';"
                + "function esc(s){return String(s).replace(/[&<>\"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]})}"
                + "var ST={RELEASING:'Airing',NOT_YET_RELEASED:'Upcoming',FINISHED:'Finished'};"
                + "function when(m){if(!m.date||!m.date[0])return 'TBA';var a=[m.date[0]];if(m.date[1])a.push(('0'+m.date[1]).slice(-2));if(m.date[2])a.push(('0'+m.date[2]).slice(-2));return a.join('-');}"
                + "function itemHtml(m){var pill=m.status==='RELEASING'?'g':(m.status==='NOT_YET_RELEASED'?'o':'');"
                + "return '<div class=\"it\"><img data-a=\"open\" data-id=\"'+m.id+'\" src=\"'+esc(m.cover)+'\" alt=\"\"><div class=\"bd\"><div class=\"ti\" data-a=\"open\" data-id=\"'+m.id+'\">'+esc(m.title)+'</div>'"
                + "+'<div><span class=\"pill '+pill+'\">'+(ST[m.status]||m.status)+'</span>'+(m.onList?'<span class=\"pill\">On your list</span>':'')+'</div>'"
                + "+'<div class=\"meta\">'+esc(when(m)+(m.format?' | '+m.format:'')+(m.score?' | '+m.score+'%':''))+'</div>'"
                + "+'<div class=\"meta\">'+esc(m.sources.join(', '))+'</div></div></div>';}"
                + "function rowHtml(kind,o,follow){return '<div class=\"row\"><div class=\"l\"><div class=\"nm\">'+esc(o.name)+(o.role?' <span class=\"pill\">'+esc(o.role)+'</span>':'')+'</div>'"
                + "+(o.count?'<div class=\"why\">In '+o.count+' of your top-rated: '+esc((o.titles||[]).join(', '))+'</div>':'')+'</div>'"
                + "+'<button data-a=\"'+(follow?'follow':'unfollow')+'\" data-k=\"'+kind+'\" data-id=\"'+o.id+'\" data-n=\"'+esc(o.name)+'\">'+(follow?'Follow':'Unfollow')+'</button></div>';}"
                + "function draw(){if(!D)return;var o=document.getElementById('out'),f=D.followed;"
                + "document.getElementById('t1').textContent='New & upcoming ('+D.items.length+')';"
                + "document.getElementById('t2').textContent='Suggestions ('+(D.suggestStudios.length+D.suggestStaff.length)+')';"
                + "document.getElementById('t3').textContent='Following ('+(f.studios.length+f.staff.length)+')';"
                + "['t1','t2','t3'].forEach(function(id){var e=document.getElementById(id);e.className='tab'+(e.dataset.tab===tab?' on':'')});"
                + "document.getElementById('onlist').checked=D.showOnList;document.getElementById('onlistBox').style.display=tab==='feed'?'inline':'none';"
                + "var s='';if(D.noToken)s='<div class=\"note err\">Log in to AniList in Seanime first.</div>';"
                + "else if(D.loading)s='<div class=\"note\">Loading from AniList... '+D.progress.done+' / '+D.progress.total+'<div class=\"bar\"><i style=\"width:'+(D.progress.total?Math.round(100*D.progress.done/D.progress.total):0)+'%\"></i></div></div>';"
                + "if(D.error&&!D.loading)s+='<div class=\"note err\">Some requests failed: '+esc(D.error)+' (Refresh to retry)</div>';"
                + "document.getElementById('status').innerHTML=s;"
                + "if(tab==='feed'){if(!D.items.length){o.innerHTML='<div class=\"note\">'+((f.studios.length+f.staff.length)?'Nothing new or upcoming from the people you follow'+(D.hiddenOnList?' (that is not already on your list)':'')+'.':'You are not following anyone yet. Open Suggestions to follow the studios and staff behind your favorites.')+'</div>';return;}"
                + "o.innerHTML='<div class=\"grid\">'+D.items.map(itemHtml).join('')+'</div>';}"
                + "else if(tab==='sug'){var h='';if(!D.topCount)h='<div class=\"note\">Rate some anime on your list first, suggestions come from your highest rated.</div>';"
                + "else{h+='<h2>Studios</h2><div class=\"rows\">'+(D.suggestStudios.length?D.suggestStudios.map(function(x){return rowHtml('studio',x,true)}).join(''):'<div class=\"note\">'+(D.loading?'Loading...':'No suggestions.')+'</div>')+'</div>';"
                + "h+='<h2>Directors, original creators and series composers</h2><div class=\"rows\">'+(D.suggestStaff.length?D.suggestStaff.map(function(x){return rowHtml('staff',x,true)}).join(''):'<div class=\"note\">'+(D.loading?'Loading...':'No suggestions.')+'</div>')+'</div>';}o.innerHTML=h;}"
                + "else{var h2='<h2>Studios</h2><div class=\"rows\">'+(f.studios.length?f.studios.map(function(x){return rowHtml('studio',x,false)}).join(''):'<div class=\"note\">None yet.</div>')+'</div>';"
                + "h2+='<h2>Staff</h2><div class=\"rows\">'+(f.staff.length?f.staff.map(function(x){return rowHtml('staff',x,false)}).join(''):'<div class=\"note\">None yet.</div>')+'</div>';o.innerHTML=h2;}}"
                + "window.webview.on('sf:data',function(d){D=d;draw();});"
                + "document.addEventListener('click',function(e){var t=e.target.closest('[data-tab],[data-a],#reload');if(!t)return;"
                + "if(t.dataset.tab){tab=t.dataset.tab;draw();return;}"
                + "if(t.id==='reload'){window.webview.send('sf:reload',{});return;}"
                + "window.webview.send('sf:act',{a:t.dataset.a,k:t.dataset.k||'',id:Number(t.dataset.id),n:t.dataset.n||''});});"
                + "document.getElementById('onlist').addEventListener('change',function(e){window.webview.send('sf:onlist',{v:e.target.checked});});"
                + "window.webview.send('sf:ready',{});"
                + "</script></body></html>"
        }
        wv.setContent(() => html())

        wv.channel.on("sf:ready", () => startLoader(false))
        wv.channel.on("sf:reload", () => {
            Object.keys(failedAt).forEach((k) => delete failedAt[k])
            startLoader(true)
        })
        wv.channel.on("sf:onlist", (p) => {
            prefs.showOnList = !!(p && p.v)
            savePrefs()
            publish()
        })
        wv.channel.on("sf:act", (p) => {
            if (!p || !p.id) return
            const id = Number(p.id)
            if (p.a === "open") {
                ctx.screen.navigateTo("/entry", { id: String(id) })
                return
            }
            const bag = p.k === "studio" ? follows.studios : p.k === "staff" ? follows.staff : null
            if (!bag) return
            if (p.a === "follow") {
                bag[id] = String(p.n || id)
                saveFollows()
                startLoader(false)
            }
            else if (p.a === "unfollow") {
                delete bag[id]
                saveFollows()
                publish()
            }
        })
    })
}
