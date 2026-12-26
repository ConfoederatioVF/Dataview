import assert from 'assert'
import * as fs from 'fs'
import * as path from 'path'
import { parseYearMonthDay } from '../../core/framework/stadester/city_metadata_framework.ts'
import { readPackedString } from '../../core/server/stadester_binary_format.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'

/**
 * Checks whether coordinates `[lon, lat]` fall inside a state bounding box `[minLng, minLat, maxLng, maxLat]`.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {[number, number, number, number] | undefined} arg2_bbox
 * @param {number} arg3_pad
 *
 * @returns {boolean}
 */
function isPointInBBox (
  arg0_lon: number,
  arg1_lat: number,
  arg2_bbox: [number, number, number, number] | undefined,
  arg3_pad: number
): boolean {
  //Convert from parameters
  let bbox = arg2_bbox
  let lat = arg1_lat
  let lon = arg0_lon
  let pad = arg3_pad

  //Guard clauses
  if (!bbox || bbox.length < 4)
    return true

  //Return statement
  return (
    lon >= bbox[0] - pad &&
    lon <= bbox[2] + pad &&
    lat >= bbox[1] - pad &&
    lat <= bbox[3] + pad
  )
}

/**
 * Validates that all 12 capital chunk files parse cleanly, contain zero encoding glitches,
 * achieve 100% verbatim alignment against Stadestér 2.0 `hot_index.bin`, and pass spot-checks.
 *
 * @returns {void}
 */
function testCapitalChunksAlignment (): void {
  //Declare local instance variables
  let aligned_entries = 0
  let acapital_ids = new Set<number>()
  let banned_keys = new Set([
    'Moscow-Idaho',
    'Mua-Malawi',
    'Lisbon-Connecticut',
    'Cologne-Italy',
    'Buda-Romania',
    'Danville-Illinois',
    'Levice-Slovakia',
    'Ogre-Latvia',
    'Baja Pur-Pakistan',
    'Madrid-Colombia',
    'Koumelo Cave. Archangelos, Rhodes-Greece',
    'Palati Cave. Naxos-Greece',
    'Laas Geel Shelter-Somaliland',
    'Barlinek-Poland',
    'San Luis Robles-Colombia',
    'Shuanglong_Chongqing-China',
    'Tenochtitlán-Mexico',
    'York-Nebraska',
    'Princeton-Florida',
    'Sarafand-Lebanon',
    'Koekelberg-Belgium',
    'Caoshi_Liaoning-China',
    'Bhartapur-India',
  ])
  let chunk_dir = path.resolve('tests/capitals/chunks')
  let chunk_files = fs.readdirSync(chunk_dir).filter((arg0_f) => /^chunk_\d+\.txt$/i.test(arg0_f)).sort()
  let hdr_pat = /^STATE:\s*\[(\d+)\]\s*(.*?)\s*\([^)]+\)\s*\[fill:\s*(#[0-9A-Fa-f]+)\]\s*$/
  let in_bbox_count = 0
  let keys_in_store = new Map<string, { lat: number; lon: number }>()
  let raw_states = JSON.parse(fs.readFileSync(path.resolve('data/atlas/temp/states.json'), 'utf-8'))
  let seen_ids = new Set<number>()
  let state_bboxes = new Map<number, [number, number, number, number]>()
  let state_timelines = new Map<number, Array<{ city: string; key: string; stop_frac: number }>>()
  let store = loadBinaryStore('stadester_2.0')
  let tl_pat = /^(\s*)(-?\d+\.\d+\.\d+)\s*->\s*(-?\d+\.\d+\.\d+):\s*(.+?)(?:\s+\[(.+)\])?\s*$/
  let total_timeline_entries = 0

  //Guard clauses
  assert(store, 'Stadestér 2.0 binary store must load.')
  assert.strictEqual(chunk_files.length, 12, 'Must have exactly 12 chunk files.')

  //Function body
  for (let i = 0; i < store!.count; i++) {
    let k = readPackedString(store!.key_buf, store!.key_offsets, i)
    if (k)
      keys_in_store.set(k, { lat: store!.lat[i], lon: store!.lon[i] })
  }

  for (let i = 0; i < raw_states.length; i++) {
    let s = raw_states[i]
    if (s && s.state_id !== undefined && Array.isArray(s.bbox) && s.bbox.length >= 4)
      state_bboxes.set(Number(s.state_id), s.bbox)
  }

  for (let f_i = 0; f_i < chunk_files.length; f_i++) {
    let file_name = chunk_files[f_i]
    let content = fs.readFileSync(path.join(chunk_dir, file_name), 'utf-8')
    assert(!content.includes('\uFFFD'), `Replacement character U+FFFD found in ${file_name}`)

    let lines = content.split(/\r?\n/)
    let cur_sid = 0
    let cur_status = 'CAPITAL'

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      let hm = hdr_pat.exec(line)
      if (hm) {
        cur_sid = Number(hm[1])
        cur_status = 'CAPITAL'
        assert(!seen_ids.has(cur_sid), `Duplicate state ID ${cur_sid} in ${file_name}`)
        seen_ids.add(cur_sid)
        continue
      }
      if (line.startsWith('---')) {
        cur_sid = 0
        continue
      }
      if (line.trim().startsWith('STATUS:')) {
        cur_status = line.trim().slice('STATUS:'.length).trim() === 'ACAPITAL' ? 'ACAPITAL' : 'CAPITAL'
        if (cur_status === 'ACAPITAL' && cur_sid)
          acapital_ids.add(cur_sid)
        continue
      }
      if (cur_status !== 'CAPITAL' || !cur_sid)
        continue

      let trimmed = line.trim()
      if (trimmed.includes('->')) {
        let tm = tl_pat.exec(line)
        assert(tm, `Malformed timeline line in ${file_name}:${i + 1}: ${line}`)
        total_timeline_entries++
        let city = tm![4].trim()
        let key = (tm![5] || '').trim()

        assert(!city.includes('['), `City name contains '[' in ${file_name}:${i + 1}: ${city}`)
        assert(key.length > 0 && key !== 'TBD', `Missing or TBD key in ${file_name}:${i + 1}: ${line}`)
        assert(!banned_keys.has(key), `Banned mislocated key '${key}' found in ${file_name}:${i + 1}: ${line}`)
        assert(keys_in_store.has(key), `Key '${key}' in ${file_name}:${i + 1} does not exist verbatim in Stadestér 2.0 hot_index.bin`)

        aligned_entries++
        let coords = keys_in_store.get(key)!
        if (isPointInBBox(coords.lon, coords.lat, state_bboxes.get(cur_sid), 2.5))
          in_bbox_count++

        if (!state_timelines.has(cur_sid))
          state_timelines.set(cur_sid, [])
        state_timelines.get(cur_sid)!.push({ city, key, stop_frac: parseYearMonthDay(tm![3]).year_frac })
      }
    }
  }

  assert.strictEqual(seen_ids.size, 7835, `Expected 7835 states, found ${seen_ids.size}`)
  for (let id = 1; id <= 7835; id++)
    assert(seen_ids.has(id), `Missing consecutive state ID ${id}`)

  assert.strictEqual(aligned_entries, total_timeline_entries, '100% of timeline entries must align verbatim to Stadestér 2.0')

  //Explicit spot-check assertions
  let s1618 = state_timelines.get(1618) || []
  assert(s1618.some((arg0_x) => arg0_x.city === 'Istakhr' && arg0_x.key === 'Marv Dasht-Iran'), 'Sasanian [1618] Istakhr -> Marv Dasht-Iran')
  assert(s1618.some((arg0_x) => arg0_x.city === 'Ctesiphon' && arg0_x.key === 'Kokhe-Iraq'), 'Sasanian [1618] Ctesiphon -> Kokhe-Iraq (not Baghdad)')

  let s7158 = state_timelines.get(7158) || []
  assert(s7158.some((arg0_x) => arg0_x.city === 'Ayan' && arg0_x.key === 'Ayan (56.46,138.18)-Russia'), 'Tungus Republic [7158] Ayan -> Ayan (56.46,138.18)-Russia')

  assert((state_timelines.get(1790) || []).some((arg0_x) => arg0_x.key === 'Alor-Pakistan'), 'Rai Dynasty [1790] -> Alor-Pakistan')
  assert((state_timelines.get(1307) || []).some((arg0_x) => arg0_x.key === 'Tyndaris-Italy'), 'Tyndaris [1307] -> Tyndaris-Italy')
  assert((state_timelines.get(7157) || []).some((arg0_x) => arg0_x.key === 'Gazi-Greece'), 'Hellenic Republic [7157] -> Gazi-Greece')
  assert((state_timelines.get(7226) || []).some((arg0_x) => arg0_x.key === 'København [agglom.]-Denmark'), 'Denmark [7226] -> København [agglom.]-Denmark')
  assert((state_timelines.get(7462) || []).some((arg0_x) => arg0_x.key === 'Beograd-Serbia'), 'Yugoslavia [7462] -> Beograd-Serbia')

  let s1548 = state_timelines.get(1548) || []
  assert(s1548.some((arg0_x) => arg0_x.key === 'Roma-Italy'), 'Roman Empire [1548] -> Roma-Italy')
  assert(s1548.some((arg0_x) => arg0_x.key === 'Milano-Italy'), 'Roman Empire [1548] -> Milano-Italy')
  assert(s1548.some((arg0_x) => arg0_x.key === 'Istanbul-Turkey'), 'Roman Empire [1548] -> Istanbul-Turkey')

  assert((state_timelines.get(4436) || []).some((arg0_x) => arg0_x.key === 'Baham-Cameroon'), 'Bamaha [4436] -> Baham-Cameroon')
  assert((state_timelines.get(5270) || []).some((arg0_x) => arg0_x.key === 'Black River Palacios-Honduras'), 'Black River [5270] -> Black River Palacios-Honduras')
  assert((state_timelines.get(5367) || []).some((arg0_x) => arg0_x.key === 'Lélouma-Guinea'), 'Koba [5367] -> Lélouma-Guinea')
  assert((state_timelines.get(5434) || []).some((arg0_x) => arg0_x.key === 'Port Louis-Falkland Islands'), 'Falkland Islands [5434] -> Port Louis-Falkland Islands')
  assert((state_timelines.get(5453) || []).some((arg0_x) => arg0_x.key === 'Ilam-Nepal'), 'Ilam [5453] -> Ilam-Nepal')
  assert((state_timelines.get(5548) || []).some((arg0_x) => arg0_x.key === 'Bargaon (Madhya Pradesh & Chhattisgarh)-India'), 'Changbhakar [5548] -> Bargaon-India')

  //Image 1, Image 2, and structural regression assertions
  assert((state_timelines.get(7150) || []).some((arg0_x) => arg0_x.key === 'Moscow-Russia'), 'USSR [7150] -> Moscow-Russia')
  assert((state_timelines.get(7669) || []).some((arg0_x) => arg0_x.key === 'Moscow-Russia'), 'Russian Federation [7669] -> Moscow-Russia')
  assert(acapital_ids.has(4191), 'Spanish America [4191] must be ACAPITAL (not Madrid-Colombia)')
  assert(acapital_ids.has(4793), 'Chartered West India Company [4793] must be ACAPITAL')
  assert(acapital_ids.has(5236), 'Ostend Company [5236] must be ACAPITAL')
  assert((state_timelines.get(6020) || []).some((arg0_x) => arg0_x.city === 'Lisbon' && arg0_x.key === 'Lisbon-Portugal'), 'UK Portugal & Brazil [6020] Lisbon -> Lisbon-Portugal')
  assert((state_timelines.get(2195) || []).some((arg0_x) => arg0_x.city === "Mu'a" && arg0_x.key === 'Vaini-Tonga'), "Tonga [2195] Mu'a -> Vaini-Tonga")
  assert((state_timelines.get(1633) || []).some((arg0_x) => arg0_x.city === 'Cologne' && arg0_x.key === 'Köln-Germany'), 'Gallic Empire [1633] Cologne -> Köln-Germany')
  assert((state_timelines.get(2404) || []).filter((arg0_x) => arg0_x.city === 'Buda').every((arg0_x) => arg0_x.key === 'Budapest-Hungary'), 'Hungary [2404] all Buda -> Budapest-Hungary')
  assert((state_timelines.get(6515) || []).some((arg0_x) => arg0_x.city === 'Danville' && arg0_x.key === 'Danville-Virginia'), 'CSA [6515] Danville -> Danville-Virginia')
  assert((state_timelines.get(3645) || []).some((arg0_x) => arg0_x.city === 'Rhodes' && arg0_x.key === 'Ródos-Greece'), 'Order of St John [3645] Rhodes -> Ródos-Greece')
  assert((state_timelines.get(6932) || []).some((arg0_x) => arg0_x.city === 'Rhodes' && arg0_x.key === 'Ródos-Greece'), 'Italian Aegean [6932] Rhodes -> Ródos-Greece')
  assert((state_timelines.get(3228) || []).some((arg0_x) => arg0_x.city === 'Naxos' && arg0_x.key === 'Grotta, Naxos-Greece'), 'Archipelago [3228] Naxos -> Grotta, Naxos-Greece')
  assert((state_timelines.get(7423) || []).some((arg0_x) => arg0_x.key === 'Hargeysa-Somalia'), 'State of Somaliland [7423] -> Hargeysa-Somalia')
  assert((state_timelines.get(7438) || []).some((arg0_x) => arg0_x.city === 'Episkopi Cantonment' && arg0_x.key === 'Episkopi Cantonment-Akrotiri and Dhekelia'), 'Akrotiri and Dhekelia [7438] -> Episkopi Cantonment-Akrotiri and Dhekelia')
  assert((state_timelines.get(7438) || []).every((arg0_x) => arg0_x.key !== 'Limassol-Cyprus'), 'Akrotiri and Dhekelia [7438] must NOT map to Limassol-Cyprus')
  assert((state_timelines.get(7644) || []).some((arg0_x) => arg0_x.key === 'Hargeysa-Somalia'), 'Republic of Somaliland [7644] -> Hargeysa-Somalia')
  assert((state_timelines.get(2108) || []).some((arg0_x) => arg0_x.key === 'Frankfurt am Main-Germany'), 'East Franks [2108] -> Frankfurt am Main-Germany')
  assert((state_timelines.get(1883) || []).some((arg0_x) => arg0_x.key === "Xi'an-China"), "Sui [1883] -> Xi'an-China")
  assert((state_timelines.get(1920) || []).filter((arg0_x) => arg0_x.city === "Chang'an").every((arg0_x) => arg0_x.key === "Xi'an-China"), "Tang [1920] Chang'an -> Xi'an-China")
  assert((state_timelines.get(1971) || []).some((arg0_x) => arg0_x.key === 'Bijapur-India'), 'Bijapur [1971] -> Bijapur-India')
  assert((state_timelines.get(1924) || []).some((arg0_x) => arg0_x.key === 'Srinagar-India'), 'Karkota [1924] -> Srinagar-India')
  assert((state_timelines.get(3820) || []).some((arg0_x) => arg0_x.city === 'Kunming' && arg0_x.key === 'Kunming-China'), 'Great Ming [3820] Kunming -> Kunming-China')
  assert((state_timelines.get(1721) || []).some((arg0_x) => arg0_x.key === 'Jiangling-China'), 'Chu [1721] -> Jiangling-China')
  assert((state_timelines.get(2032) || []).some((arg0_x) => arg0_x.city === 'Rustaq' && arg0_x.key === 'Ar-Rustâq-Oman'), 'Oman [2032] Rustaq -> Ar-Rustâq-Oman')
  assert((state_timelines.get(4035) || []).some((arg0_x) => arg0_x.key === 'Shigatse-China'), 'Rinpungpa [4035] -> Shigatse-China')
  assert((state_timelines.get(3277) || []).some((arg0_x) => arg0_x.key === 'Akko-Israel'), 'Teutonic Order [3277] -> Akko-Israel')
  assert((state_timelines.get(3277) || []).some((arg0_x) => arg0_x.key === 'Venice-Italy'), 'Teutonic Order [3277] -> Venice-Italy')
  assert((state_timelines.get(2219) || []).some((arg0_x) => arg0_x.key === 'Al Qayrawân-Tunisia'), 'Fatimid [2219] -> Al Qayrawân-Tunisia')
  assert((state_timelines.get(2219) || []).some((arg0_x) => arg0_x.key === 'Cairo-Egypt'), 'Fatimid [2219] -> Cairo-Egypt')
  assert((state_timelines.get(2219) || []).some((arg0_x) => arg0_x.key === 'Mahdia-Tunisia'), 'Fatimid [2219] -> Mahdia-Tunisia')
  assert((state_timelines.get(7381) || []).some((arg0_x) => arg0_x.key === 'Cairo-Egypt'), 'Arab Republic of Egypt [7381] -> Cairo-Egypt')

  assert((state_timelines.get(6013) || []).some((arg0_x) => arg0_x.key === 'Berlin-Germany'), 'Prussia [6013] -> Berlin-Germany')
  assert((state_timelines.get(6627) || []).some((arg0_x) => arg0_x.key === 'Bogotá-Colombia'), 'United States of Colombia [6627] -> Bogotá-Colombia')
  assert((state_timelines.get(4017) || []).some((arg0_x) => arg0_x.key === 'Ciudad de México-Mexico'), 'Aztec Empire [4017] -> Ciudad de México-Mexico')
  assert((state_timelines.get(7117) || []).some((arg0_x) => arg0_x.key === 'Bayrût-Lebanon'), 'Greater Lebanon [7117] -> Bayrût-Lebanon')
  assert((state_timelines.get(7171) || []).some((arg0_x) => arg0_x.key === 'Bayrût-Lebanon'), 'Lebanese Republic [7171] -> Bayrût-Lebanon')
  assert((state_timelines.get(3088) || []).some((arg0_x) => arg0_x.key === 'Brussel-Belgium'), 'Duchy of Brabant [3088] -> Brussel-Belgium')
  assert((state_timelines.get(3455) || []).some((arg0_x) => arg0_x.key === 'Beijing-China'), 'Great Yuan [3455] -> Beijing-China')
  assert((state_timelines.get(3909) || []).some((arg0_x) => arg0_x.key === 'Beijing-China'), 'Principality of Yan [3909] -> Beijing-China')
  assert((state_timelines.get(5486) || []).some((arg0_x) => arg0_x.city === 'York' && arg0_x.key === 'York-Pennsylvania'), 'USA [5486] York -> York-Pennsylvania')
  assert((state_timelines.get(5486) || []).some((arg0_x) => arg0_x.city === 'Princeton' && arg0_x.key === 'Princeton-New Jersey'), 'USA [5486] Princeton -> Princeton-New Jersey')
  assert((state_timelines.get(4385) || []).filter((arg0_x) => arg0_x.city === 'Agra').every((arg0_x) => arg0_x.key === 'Agra-India'), 'Mughal [4385] all Agra -> Agra-India')
  assert((state_timelines.get(4824) || []).some((arg0_x) => arg0_x.key === 'Shenyang-China'), 'Great Qing [4824] -> Shenyang-China')
  assert((state_timelines.get(4824) || []).some((arg0_x) => arg0_x.key === 'Beijing-China'), 'Great Qing [4824] -> Beijing-China')
  assert((state_timelines.get(4324) || []).some((arg0_x) => arg0_x.key === 'Accra (Agglomeration)-Ghana'), 'Ga [4324] -> Accra (Agglomeration)-Ghana')
  assert((state_timelines.get(7347) || []).some((arg0_x) => arg0_x.key === 'Yerushalayim-Israel'), 'State of Israel [7347] -> Yerushalayim-Israel')
  assert((state_timelines.get(7695) || []).some((arg0_x) => arg0_x.key === 'Yerushalayim-Israel'), 'State of Palestine [7695] -> Yerushalayim-Israel')
  assert((state_timelines.get(7076) || []).some((arg0_x) => arg0_x.key === 'Charkiv-Ukraine'), 'Ukrainian SSR [7076] -> Charkiv-Ukraine')
  assert((state_timelines.get(7782) || []).some((arg0_x) => arg0_x.key === 'Arbíl-Iraq'), 'Kurdistan Region [7782] -> Arbíl-Iraq')
  assert((state_timelines.get(1536) || []).some((arg0_x) => arg0_x.key === 'Hims-Syria'), 'Kingdom of Emesa [1536] -> Hims-Syria')
  assert((state_timelines.get(6634) || []).some((arg0_x) => arg0_x.key === 'Sandakan-Malaysia_2'), 'State of North Borneo [6634] -> Sandakan-Malaysia_2')
  assert((state_timelines.get(1371) || []).some((arg0_x) => arg0_x.key === 'Patna-India'), 'Maurya Empire [1371] -> Patna-India')
  assert((state_timelines.get(1443) || []).some((arg0_x) => arg0_x.key === 'Datong-China'), 'Wei [1443] -> Datong-China')
  assert((state_timelines.get(1443) || []).filter((arg0_x) => arg0_x.city === 'Luoyang').every((arg0_x) => arg0_x.key === 'Luoyang-China'), 'Wei [1443] all Luoyang -> Luoyang-China')
  assert((state_timelines.get(2142) || []).some((arg0_x) => arg0_x.key === 'Zhangye-China'), 'Ganzhou Uyghur Kingdom [2142] -> Zhangye-China')

  //Erroneous polity lifetime pruning assertions
  assert(acapital_ids.has(4311), 'Mascarene Islands [4311] must be ACAPITAL')
  assert((state_timelines.get(4363) || []).every((arg0_x) => arg0_x.stop_frac <= 1672), 'Panama [4363] must stop at <= 1672 (1671.1.28)')
  assert((state_timelines.get(1) || []).every((arg0_x) => arg0_x.stop_frac <= -3248), 'Andjety God Land [1] must stop <= -3248')
  assert((state_timelines.get(12) || []).every((arg0_x) => arg0_x.stop_frac <= -2348), 'Eridu [12] must stop <= -2348')
  assert((state_timelines.get(1507) || []).every((arg0_x) => arg0_x.stop_frac <= -19), 'Datta Dynasty [1507] must stop <= -19')
  assert((state_timelines.get(1500) || []).every((arg0_x) => arg0_x.stop_frac <= -87), 'The Five Dravidians [1500] must stop <= -87')
  assert((state_timelines.get(1345) || []).every((arg0_x) => arg0_x.stop_frac <= 1280), 'Chola Dynasty [1345] must stop <= 1280')
  assert((state_timelines.get(4835) || []).every((arg0_x) => arg0_x.stop_frac <= 1797), 'Dutch Ceylon [4835] must stop <= 1797')
  assert((state_timelines.get(4960) || []).every((arg0_x) => arg0_x.stop_frac <= 1713), 'Province of Carolina [4960] must stop <= 1713')
  assert((state_timelines.get(4358) || []).every((arg0_x) => arg0_x.stop_frac <= 1687), 'Sultanate of Bijapur [4358] must stop <= 1687')

  let bbox_pct = ((in_bbox_count/total_timeline_entries)*100).toFixed(2)
  console.log(`[testCapitalChunksAlignment] States: ${seen_ids.size}, Timeline entries: ${total_timeline_entries}, Aligned: ${aligned_entries} (100.00%), In-bbox (<=2.5deg): ${in_bbox_count} (${bbox_pct}%)`)
  console.log('[testCapitalChunksAlignment] All tests passed.')
}

testCapitalChunksAlignment()
