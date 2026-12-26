import assert from 'assert'
import { getStateCapitalInfo } from '../../core/server/atlas_city_resolver.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'
import { CAP_STATE_ID_NULL, readPackedString } from '../../core/server/stadester_binary_format.ts'
import { getStateById } from '../../core/server/stadester_metadata.ts'

import type { BinaryDatasetStore } from '../../core/server/stadester_binary_format.ts'

/**
 * Checks whether actual coordinates are within tolerance of expected coordinates.
 *
 * @param {number[] | undefined} arg0_actual
 * @param {[number, number]} arg1_expected
 * @param {number} [arg2_tolerance=0.01]
 *
 * @returns {boolean}
 */
let isCoordsNear = function (arg0_actual: number[] | undefined, arg1_expected: [number, number], arg2_tolerance?: number): boolean {
  //Convert from parameters
  let actual = arg0_actual
  let expected = arg1_expected
  let tolerance = arg2_tolerance !== undefined ? arg2_tolerance : 0.01

  //Guard clauses
  if (!actual || actual.length < 2)
    return false

  //Function body
  let d_lng = Math.abs(actual[0] - expected[0])
  let d_lat = Math.abs(actual[1] - expected[1])

  //Return statement
  return d_lng <= tolerance && d_lat <= tolerance
}


/**
 * Collects all capital bindings for a given city key from the binary store.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_city_key
 *
 * @returns {Array<{ state_id: number; year_frac: number }>}
 */
let getBinaryCapitalBindings = function (arg0_store: BinaryDatasetStore, arg1_city_key: string): Array<{ state_id: number; year_frac: number }> {
  //Convert from parameters
  let store = arg0_store
  let city_key = arg1_city_key

  //Declare local instance variables
  let bindings: Array<{ state_id: number; year_frac: number }> = []
  let city_index = -1

  //Function body
  for (let i = 0; i < store.count; i++) {
    let k = readPackedString(store.key_buf, store.key_offsets, i)
    if (k === city_key) {
      city_index = i
      break
    }
  }

  //Guard clauses
  if (city_index < 0)
    return bindings

  let off_start = store.cap_city_off[city_index]
  let len = store.cap_city_len[city_index]
  for (let x = 0; x < len; x++) {
    let off = off_start + x
    let state_id = store.cap_state_id[off]
    if (state_id === CAP_STATE_ID_NULL)
      continue
    bindings.push({ state_id: state_id, year_frac: store.cap_year_frac[off] })
  }

  //Return statement
  return bindings
}


/**
 * Resolves the active capital state ID for a given city key at `year_frac` from the binary store.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_city_key
 * @param {number} arg2_year_frac
 *
 * @returns {number | null}
 */
let getBinaryCapitalStateAtYear = function (
  arg0_store: BinaryDatasetStore,
  arg1_city_key: string,
  arg2_year_frac: number
): number | null {
  //Convert from parameters
  let city_key = arg1_city_key
  let store = arg0_store
  let year_frac = arg2_year_frac

  //Declare local instance variables
  let city_index = -1
  let records: Array<{ state_id: number; year_frac: number }> = []

  //Function body
  for (let i = 0; i < store.count; i++) {
    let k = readPackedString(store.key_buf, store.key_offsets, i)
    if (k === city_key) {
      city_index = i
      break
    }
  }

  //Guard clauses
  if (city_index < 0)
    return null

  let off_start = store.cap_city_off[city_index]
  let len = store.cap_city_len[city_index]
  for (let x = 0; x < len; x++) {
    let off = off_start + x
    records.push({ state_id: store.cap_state_id[off], year_frac: store.cap_year_frac[off] })
  }
  records.sort((arg0_a, arg1_b) => arg0_a.year_frac - arg1_b.year_frac)

  let active_sid: number | null = null
  for (let x = 0; x < records.length; x++) {
    if (records[x].year_frac <= year_frac)
      active_sid = records[x].state_id === CAP_STATE_ID_NULL ? null : records[x].state_id
    else
      break
  }

  //Return statement
  return active_sid
}


/**
 * Executes end-to-end assertions for Stadestér 2.0 state capital resolution and hot index binding.
 *
 * @returns {void}
 */
let runStateCapitalsE2ETests = function (): void {
  //Declare local instance variables
  let sas_225 = getStateCapitalInfo(1618, 225, undefined, getStateById)
  let sas_257 = getStateCapitalInfo(1618, 257, undefined, getStateById)
  let st_1633_265 = getStateCapitalInfo(1633, 265, undefined, getStateById)
  let st_1721_404 = getStateCapitalInfo(1721, 404.2, undefined, getStateById)
  let st_1920_750 = getStateCapitalInfo(1920, 750, undefined, getStateById)
  let st_1924_700 = getStateCapitalInfo(1924, 700, undefined, getStateById)
  let st_1971_1505 = getStateCapitalInfo(1971, 1505, undefined, getStateById)
  let st_2032_1700 = getStateCapitalInfo(2032, 1700, undefined, getStateById)
  let st_2108_860 = getStateCapitalInfo(2108, 860, undefined, getStateById)
  let st_2195_1500 = getStateCapitalInfo(2195, 1500, undefined, getStateById)
  let st_2404_1450 = getStateCapitalInfo(2404, 1450, undefined, getStateById)
  let st_3228_1400 = getStateCapitalInfo(3228, 1400, undefined, getStateById)
  let st_3455_1300 = getStateCapitalInfo(3455, 1300, undefined, getStateById)
  let st_3645_1400 = getStateCapitalInfo(3645, 1400, undefined, getStateById)
  let st_3820_1657 = getStateCapitalInfo(3820, 1657, undefined, getStateById)
  let st_4017_1500 = getStateCapitalInfo(4017, 1500, undefined, getStateById)
  let st_4035_1500 = getStateCapitalInfo(4035, 1500, undefined, getStateById)
  let st_4191_1675 = getStateCapitalInfo(4191, 1675, undefined, getStateById)
  let st_4793_1650 = getStateCapitalInfo(4793, 1650, undefined, getStateById)
  let st_5236_1725 = getStateCapitalInfo(5236, 1725, undefined, getStateById)
  let st_5486_1778 = getStateCapitalInfo(5486, 1778, undefined, getStateById)
  let st_5486_1783 = getStateCapitalInfo(5486, 1783.7, undefined, getStateById)
  let st_6013_1840 = getStateCapitalInfo(6013, 1840, undefined, getStateById)
  let st_6020_1822 = getStateCapitalInfo(6020, 1822, undefined, getStateById)
  let st_6515_1865 = getStateCapitalInfo(6515, 1865.27, undefined, getStateById)
  let st_6627_1877 = getStateCapitalInfo(6627, 1877, undefined, getStateById)
  let st_7150_1950 = getStateCapitalInfo(7150, 1950, undefined, getStateById)
  let st_7171_1940 = getStateCapitalInfo(7171, 1940, undefined, getStateById)
  let st_7174_1926 = getStateCapitalInfo(7174, 1926.8, undefined, getStateById)
  let st_7174_1930 = getStateCapitalInfo(7174, 1930, undefined, getStateById)
  let st_7174_1940 = getStateCapitalInfo(7174, 1940, undefined, getStateById)
  let st_7183_1929 = getStateCapitalInfo(7183, 1929.5, undefined, getStateById)
  let st_7184_2000 = getStateCapitalInfo(7184, 2000, undefined, getStateById)
  let st_7347_1980 = getStateCapitalInfo(7347, 1980, undefined, getStateById)
  let st_7423_1960 = getStateCapitalInfo(7423, 1960.49, undefined, getStateById)
  let st_7438_2020 = getStateCapitalInfo(7438, 2020, undefined, getStateById)
  let st_7669_2000 = getStateCapitalInfo(7669, 2000, undefined, getStateById)
  let tungus_1924 = getStateCapitalInfo(7158, 1924.8, undefined, getStateById)

  //Function body
  assert.strictEqual(sas_257.capname, 'Ctesiphon', `[1618]@257 expected capname 'Ctesiphon', got '${sas_257.capname}'`)
  assert.strictEqual(sas_257.capkey, 'Kokhe-Iraq', `[1618]@257 expected capkey 'Kokhe-Iraq', got '${sas_257.capkey}'`)
  assert.ok(isCoordsNear(sas_257.cap_coords, [44.55198, 33.09914], 0.02), `[1618]@257 expected Ctesiphon coords ~[44.55198, 33.09914], got ${JSON.stringify(sas_257.cap_coords)}`)

  assert.strictEqual(sas_225.capname, 'Istakhr', `[1618]@225 expected capname 'Istakhr', got '${sas_225.capname}'`)
  assert.strictEqual(sas_225.capkey, 'Marv Dasht-Iran', `[1618]@225 expected capkey 'Marv Dasht-Iran', got '${sas_225.capkey}'`)

  assert.strictEqual(tungus_1924.capname, 'Ayan', `[7158]@1924.8 expected capname 'Ayan', got '${tungus_1924.capname}'`)
  assert.strictEqual(tungus_1924.capkey, 'Ayan (56.46,138.18)-Russia', `[7158]@1924.8 expected capkey 'Ayan (56.46,138.18)-Russia', got '${tungus_1924.capkey}'`)
  assert.ok(isCoordsNear(tungus_1924.cap_coords, [138.17625, 56.4631], 0.02), `[7158]@1924.8 expected Ayan coords ~[138.17625, 56.4631], got ${JSON.stringify(tungus_1924.cap_coords)}`)

  assert.strictEqual(st_7150_1950.capkey, 'Moscow-Russia', `[7150]@1950 expected 'Moscow-Russia', got '${st_7150_1950.capkey}'`)
  assert.ok(isCoordsNear(st_7150_1950.cap_coords, [37.6175, 55.752], 0.02), `[7150]@1950 expected Moscow coords ~[37.6175, 55.752], got ${JSON.stringify(st_7150_1950.cap_coords)}`)
  assert.strictEqual(st_7669_2000.capkey, 'Moscow-Russia', `[7669]@2000 expected 'Moscow-Russia', got '${st_7669_2000.capkey}'`)
  assert.ok(isCoordsNear(st_7669_2000.cap_coords, [37.6175, 55.752], 0.02), `[7669]@2000 expected Moscow coords ~[37.6175, 55.752], got ${JSON.stringify(st_7669_2000.cap_coords)}`)

  assert.strictEqual(st_4191_1675.is_acapital, true, `[4191]@1675 expected is_acapital === true`)
  assert.strictEqual(st_4191_1675.capkey, undefined, `[4191]@1675 expected capkey === undefined, got '${st_4191_1675.capkey}'`)
  assert.strictEqual(st_4793_1650.is_acapital, true, `[4793]@1650 expected is_acapital === true`)
  assert.strictEqual(st_5236_1725.is_acapital, true, `[5236]@1725 expected is_acapital === true`)

  assert.strictEqual(st_6020_1822.capkey, 'Lisbon-Portugal', `[6020]@1822 expected 'Lisbon-Portugal', got '${st_6020_1822.capkey}'`)
  assert.strictEqual(st_2195_1500.capkey, 'Vaini-Tonga', `[2195]@1500 expected 'Vaini-Tonga', got '${st_2195_1500.capkey}'`)
  assert.strictEqual(st_1633_265.capkey, 'Köln-Germany', `[1633]@265 expected 'Köln-Germany', got '${st_1633_265.capkey}'`)
  assert.strictEqual(st_2404_1450.capkey, 'Budapest-Hungary', `[2404]@1450 expected 'Budapest-Hungary', got '${st_2404_1450.capkey}'`)
  assert.strictEqual(st_6515_1865.capkey, 'Danville-Virginia', `[6515]@1865.27 expected 'Danville-Virginia', got '${st_6515_1865.capkey}'`)
  assert.strictEqual(st_3645_1400.capkey, 'Ródos-Greece', `[3645]@1400 expected 'Ródos-Greece', got '${st_3645_1400.capkey}'`)
  assert.strictEqual(st_3228_1400.capkey, 'Grotta, Naxos-Greece', `[3228]@1400 expected 'Grotta, Naxos-Greece', got '${st_3228_1400.capkey}'`)
  assert.strictEqual(st_7423_1960.capkey, 'Hargeysa-Somalia', `[7423]@1960.49 expected 'Hargeysa-Somalia', got '${st_7423_1960.capkey}'`)
  assert.strictEqual(st_2108_860.capkey, 'Frankfurt am Main-Germany', `[2108]@860 expected 'Frankfurt am Main-Germany', got '${st_2108_860.capkey}'`)
  assert.strictEqual(st_1920_750.capkey, "Xi'an-China", `[1920]@750 expected "Xi'an-China", got '${st_1920_750.capkey}'`)
  assert.strictEqual(st_1971_1505.capkey, 'Bijapur-India', `[1971]@1505 expected 'Bijapur-India', got '${st_1971_1505.capkey}'`)
  assert.strictEqual(st_1924_700.capkey, 'Srinagar-India', `[1924]@700 expected 'Srinagar-India', got '${st_1924_700.capkey}'`)
  assert.strictEqual(st_3820_1657.capkey, 'Kunming-China', `[3820]@1657 expected 'Kunming-China', got '${st_3820_1657.capkey}'`)
  assert.strictEqual(st_1721_404.capkey, 'Jiangling-China', `[1721]@404.2 expected 'Jiangling-China', got '${st_1721_404.capkey}'`)
  assert.strictEqual(st_2032_1700.capkey, 'Ar-Rustâq-Oman', `[2032]@1700 expected 'Ar-Rustâq-Oman', got '${st_2032_1700.capkey}'`)
  assert.strictEqual(st_4035_1500.capkey, 'Shigatse-China', `[4035]@1500 expected 'Shigatse-China', got '${st_4035_1500.capkey}'`)
  assert.strictEqual(st_6013_1840.capkey, 'Berlin-Germany', `[6013]@1840 expected 'Berlin-Germany', got '${st_6013_1840.capkey}'`)
  assert.strictEqual(st_6627_1877.capkey, 'Bogotá-Colombia', `[6627]@1877 expected 'Bogotá-Colombia', got '${st_6627_1877.capkey}'`)
  assert.strictEqual(st_4017_1500.capkey, 'Ciudad de México-Mexico', `[4017]@1500 expected 'Ciudad de México-Mexico', got '${st_4017_1500.capkey}'`)
  assert.strictEqual(st_3455_1300.capkey, 'Beijing-China', `[3455]@1300 expected 'Beijing-China', got '${st_3455_1300.capkey}'`)
  assert.strictEqual(st_7171_1940.capkey, 'Bayrût-Lebanon', `[7171]@1940 expected 'Bayrût-Lebanon', got '${st_7171_1940.capkey}'`)
  assert.strictEqual(st_7347_1980.capkey, 'Yerushalayim-Israel', `[7347]@1980 expected 'Yerushalayim-Israel', got '${st_7347_1980.capkey}'`)
  assert.strictEqual(st_5486_1778.capkey, 'York-Pennsylvania', `[5486]@1778 expected 'York-Pennsylvania', got '${st_5486_1778.capkey}'`)
  assert.strictEqual(st_5486_1783.capkey, 'Princeton-New Jersey', `[5486]@1783.7 expected 'Princeton-New Jersey', got '${st_5486_1783.capkey}'`)

  assert.strictEqual(st_7174_1940.capname, 'Chongqing', `[7174]@1940 expected 'Chongqing', got '${st_7174_1940.capname}'`)
  assert.strictEqual(st_7174_1930.capname, 'Nanjing', `[7174]@1930 expected 'Nanjing', got '${st_7174_1930.capname}'`)
  assert.strictEqual(st_7174_1926.capname, 'Guangzhou', `[7174]@1926.8 expected 'Guangzhou', got '${st_7174_1926.capname}'`)

  assert.strictEqual(st_7183_1929.capname, 'Kabul', `[7183]@1929.5 expected 'Kabul', got '${st_7183_1929.capname}'`)
  assert.strictEqual(st_7183_1929.is_acapital, false, `[7183]@1929.5 expected is_acapital === false`)

  assert.strictEqual(st_7184_2000.capname, 'Vatican City', `[7184]@2000 expected 'Vatican City', got '${st_7184_2000.capname}'`)

  assert.strictEqual(st_7438_2020.capname, 'Episkopi Cantonment', `[7438]@2020 expected 'Episkopi Cantonment', got '${st_7438_2020.capname}'`)
  assert.strictEqual(st_7438_2020.capkey, 'Episkopi Cantonment-Akrotiri and Dhekelia', `[7438]@2020 expected 'Episkopi Cantonment-Akrotiri and Dhekelia', got '${st_7438_2020.capkey}'`)
  assert.ok(isCoordsNear(st_7438_2020.cap_coords, [32.8375, 34.67611], 0.01), `[7438]@2020 expected Episkopi Cantonment coords ~[32.8375, 34.67611], got ${JSON.stringify(st_7438_2020.cap_coords)}`)

  let store = loadBinaryStore('stadester_2.0')
  assert.ok(store !== null, 'Expected stadester_2.0 binary store to load')

  let ayan_bindings = getBinaryCapitalBindings(store, 'Ayan (56.46,138.18)-Russia')
  let baghdad_bindings = getBinaryCapitalBindings(store, 'Baghdád-Iraq')
  let episkopi_cant_bindings = getBinaryCapitalBindings(store, 'Episkopi Cantonment-Akrotiri and Dhekelia')
  let kokhe_bindings = getBinaryCapitalBindings(store, 'Kokhe-Iraq')
  let limassol_bindings = getBinaryCapitalBindings(store, 'Limassol-Cyprus')
  let madrid_co_bindings = getBinaryCapitalBindings(store, 'Madrid-Colombia')
  let moscow_id_bindings = getBinaryCapitalBindings(store, 'Moscow-Idaho')
  let moscow_ru_bindings = getBinaryCapitalBindings(store, 'Moscow-Russia')
  let ochotsk_bindings = getBinaryCapitalBindings(store, 'Ochotsk-Russia')

  assert.ok(episkopi_cant_bindings.some((b) => b.state_id === 7438), `Expected Episkopi Cantonment-Akrotiri and Dhekelia binary store to bind state 7438, got ${JSON.stringify(episkopi_cant_bindings)}`)
  assert.ok(!limassol_bindings.some((b) => b.state_id === 7438), `Expected Limassol-Cyprus binary store NOT to bind state 7438, got ${JSON.stringify(limassol_bindings)}`)
  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Episkopi Cantonment-Akrotiri and Dhekelia', 2020), 7438, 'Episkopi Cantonment@2020 expected state 7438')
  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Limassol-Cyprus', 2020), null, 'Limassol-Cyprus@2020 expected null')

  assert.ok(kokhe_bindings.some((b) => b.state_id === 1618 && Math.round(b.year_frac) === 257 || (b.state_id === 1618 && b.year_frac >= 226 && b.year_frac <= 651)), `Expected Kokhe-Iraq binary store to bind state 1618 during 226..651, got ${JSON.stringify(kokhe_bindings)}`)
  assert.ok(!baghdad_bindings.some((b) => b.state_id === 1618), `Expected Baghdád-Iraq binary store NOT to bind state 1618, got ${JSON.stringify(baghdad_bindings)}`)

  assert.ok(ayan_bindings.some((b) => b.state_id === 7158), `Expected Ayan (56.46,138.18)-Russia binary store to bind state 7158, got ${JSON.stringify(ayan_bindings)}`)
  assert.ok(!ochotsk_bindings.some((b) => b.state_id === 7158), `Expected Ochotsk-Russia binary store NOT to bind state 7158, got ${JSON.stringify(ochotsk_bindings)}`)

  assert.ok(moscow_ru_bindings.some((b) => b.state_id === 7150), `Expected Moscow-Russia binary store to bind state 7150 (USSR), got ${JSON.stringify(moscow_ru_bindings)}`)
  assert.ok(moscow_ru_bindings.some((b) => b.state_id === 7669), `Expected Moscow-Russia binary store to bind state 7669 (Russian Federation), got ${JSON.stringify(moscow_ru_bindings)}`)
  assert.strictEqual(moscow_id_bindings.length, 0, `Expected Moscow-Idaho binary store to have 0 state capital bindings, got ${JSON.stringify(moscow_id_bindings)}`)
  assert.ok(!madrid_co_bindings.some((b) => b.state_id === 4191), `Expected Madrid-Colombia binary store NOT to bind state 4191 (Spanish America), got ${JSON.stringify(madrid_co_bindings)}`)

  //Erroneous polity lifetime pruning + covered NULL-gap masking (Rule C) + blank-hole preservation
  assert.strictEqual(getStateCapitalInfo(4363, 1600, undefined, getStateById).capkey, 'Panamá City-Panama', '[4363]@1600 expected Panamá City-Panama')
  assert.strictEqual(getStateCapitalInfo(4363, 1600, undefined, getStateById).is_acapital, false, '[4363]@1600 expected is_acapital === false')
  assert.strictEqual(getStateCapitalInfo(4363, 1672, undefined, getStateById).is_acapital, true, '[4363]@1672 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4363, 1672, undefined, getStateById).capkey, undefined, '[4363]@1672 expected capkey === undefined')
  assert.strictEqual(getStateCapitalInfo(4363, 1808.41, undefined, getStateById).is_acapital, true, '[4363]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4363, 1808.41, undefined, getStateById).capname, undefined, '[4363]@1808.41 expected capname === undefined')

  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Panamá City-Panama', 1600), 4363, 'Panamá City-Panama@1600 expected state 4363')
  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Panamá City-Panama', 1808.41), null, 'Panamá City-Panama@1808.41 expected null')
  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Panamá City-Panama', 1995), 6901, 'Panamá City-Panama@1995 expected state 6901')
  assert.strictEqual(getBinaryCapitalStateAtYear(store, 'Panamá City-Panama', 2020), 6901, 'Panamá City-Panama@2020 expected state 6901')

  assert.strictEqual(getStateCapitalInfo(4311, 1808.41, undefined, getStateById).is_acapital, true, '[4311]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(1, 1000, undefined, getStateById).is_acapital, true, '[1]@1000 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(12, 1000, undefined, getStateById).is_acapital, true, '[12]@1000 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(1507, 500, undefined, getStateById).is_acapital, true, '[1507]@500 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(1500, 500, undefined, getStateById).is_acapital, true, '[1500]@500 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(1345, 1100, undefined, getStateById).capkey, 'Gangaikonda Cholapuram-India', '[1345]@1100 expected Gangaikonda Cholapuram-India')
  assert.strictEqual(getStateCapitalInfo(1345, 1400, undefined, getStateById).is_acapital, true, '[1345]@1400 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4835, 1700, undefined, getStateById).capname, 'Colombo', '[4835]@1700 expected Colombo')
  assert.strictEqual(getStateCapitalInfo(4835, 1808.41, undefined, getStateById).is_acapital, true, '[4835]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4960, 1720, undefined, getStateById).is_acapital, true, '[4960]@1720 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4358, 1700, undefined, getStateById).is_acapital, true, '[4358]@1700 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(1971, 700, undefined, getStateById).is_acapital, true, '[1971]@700 expected is_acapital === true')

  assert.strictEqual(getStateCapitalInfo(2709, 1808.41, undefined, getStateById).is_acapital, true, '[2709]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(4579, 1808.41, undefined, getStateById).is_acapital, true, '[4579]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(2149, 1808.41, undefined, getStateById).is_acapital, true, '[2149]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(2404, 1808.41, undefined, getStateById).is_acapital, true, '[2404]@1808.41 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(7704, 2010, undefined, getStateById).is_acapital, true, '[7704]@2010 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(7381, 1965, undefined, getStateById).is_acapital, true, '[7381]@1965 expected is_acapital === true')
  assert.strictEqual(getStateCapitalInfo(7381, 1980, undefined, getStateById).capkey, 'Cairo-Egypt', '[7381]@1980 expected Cairo-Egypt')

  assert.strictEqual(getStateCapitalInfo(7197, 1970, undefined, getStateById).is_acapital, false, '[7197]@1970 expected is_acapital === false')
  assert.strictEqual(getStateCapitalInfo(7197, 1970, undefined, getStateById).capname, 'Bangkok', '[7197]@1970 expected Bangkok')
  assert.strictEqual(getStateCapitalInfo(6901, 1995, undefined, getStateById).is_acapital, false, '[6901]@1995 expected is_acapital === false')
  assert.strictEqual(getStateCapitalInfo(6901, 1995, undefined, getStateById).capkey, 'Panamá City-Panama', '[6901]@1995 expected Panamá City-Panama')
  assert.strictEqual(getStateCapitalInfo(7547, 2020, undefined, getStateById).is_acapital, false, '[7547]@2020 expected is_acapital === false')

  console.log('[testStateCapitalsE2E] All resolver and binary store assertions passed.')
}

runStateCapitalsE2ETests()
