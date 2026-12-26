import * as fs from 'fs'
import * as path from 'path'
import {
  normalizeCapitalNameStem,
  normalizeCityAlias,
  parseYearMonthDay,
} from '../../core/framework/stadester/city_metadata_framework.ts'
import { UfDate } from '../../core/framework/utils/uf_date.ts'
import { parseNaissanceKeyframes } from '../../core/server/atlas_naissance_loader.ts'
import {
  FLAG_IS_GHSL,
  readPackedString,
} from '../../core/server/stadester_binary_format.ts'
import { loadBinaryStore } from '../../core/server/stadester_compiler.ts'

interface HoleEntry {
  bbox: [number, number, number, number]
  ring: number[][]
  span: number
}

interface RingEntry {
  bbox: [number, number, number, number]
  holes: HoleEntry[]
  outer: number[][]
}

interface PolyKeyframe {
  end_frac: number
  rings: RingEntry[]
  year_frac: number
}

interface StatePolygonRecord {
  frames: PolyKeyframe[]
  max_ring_span: number
  sum_lat: number
  sum_lon: number
  vertex_count: number
}

interface SettlementRecord {
  country: string
  hist_spans: Array<{ name: string; start_frac: number; stop_frac: number }>
  idx: number
  is_agglomeration: boolean
  is_cap_tier: boolean
  is_ghsl: boolean
  key: string
  lat: number
  lon: number
  max_pop: number
  max_year: number
  min_year: number
  name: string
  other_names: string[]
}

interface HistIndexEntry {
  idx: number
  start_frac: number
  stop_frac: number
}

interface StateRecord {
  bbox?: [number, number, number, number]
  name: string
  start_year?: number
  stop_year?: number
}

interface CandidateMatch {
  match_tier: number
  rec: SettlementRecord
  score: number
  source: string
}

let CURATED_STATE_OVERRIDES: Record<string, string> = {
  '560|sanmenxia': 'Xingxianji-China',
  '1163|aigai': 'Vergína-Greece',
  '1400|chalcis': 'Egriboz-Greece',
  '1443|datong': 'Datong-China',
  '1602|rome': 'Roma-Italy',
  '1604|lugdunum': 'Lyon-France',
  '1702|huatai': 'Hua-China',
  '1729|trier': 'Trier-Germany',
  '1743|hastinapur': 'Hastinapura-India',
  '1971|bijapur': 'Bijapur-India',
  '2035|malkhed': 'Manyakheta-India',
  '2106|lhasa': 'Lhasa-China',
  '2108|frankfurt': 'Frankfurt am Main-Germany',
  '2142|zhangye': 'Zhangye-China',
  '2152|frankfurt': 'Frankfurt am Main-Germany',
  '2164|compiègne': 'Compiègne-France',
  '2168|frankfurt': 'Frankfurt am Main-Germany',
  '2187|frankfurt': 'Frankfurt am Main-Germany',
  '2195|mu\'a': 'Vaini-Tonga',
  '2250|lhasa': 'Lhasa-China',
  '2569|gorgan': 'Gorgân-Iran',
  '2592|brene': 'Bitterfeld-Germany',
  '2882|rio de janeiro': 'Rio de Janeiro-Brazil',
  '2929|bhojpur': 'Ara-India',
  '2929|palamu': 'Daltenganj-India',
  '3159|asben': 'Agadez-Niger',
  '3277|acre': 'Akko-Israel',
  '3277|venice': 'Venice-Italy',
  '3277|wien': 'Greater Wien-Austria',
  '3400|ghazni': 'Ghazni-Afghanistan',
  '3645|birgu': 'Cospicua-Malta_2',
  '3675|mologa': 'Volga-Russia',
  '4145|cidade velha': 'Cidade Velha-Cape Verde',
  '4403|tanah abang': 'Tanah Rata-Malaysia',
  '4615|roanoke island': 'Roanoke Island-North Carolina',
  '4696|fernando de noronha': 'Rio do Fogo-Brazil',
  '4868|guilin': 'Guilin-China',
  '4868|nanning': 'Nanning-China',
  '4868|zhaoqing': 'Zhaoqing-China_2',
  '4979|georgetown': 'Plymouth-Trinidad and Tobago',
  '5012|georgetown': 'Plymouth-Trinidad and Tobago',
  '5101|bungu': 'Mbuyuni-United Republic of Tanzania',
  '5165|fort dauphin': 'Taolanaro-Madagascar',
  '5221|turin': 'Turin-Italy',
  '5367|koba': 'Lélouma-Guinea',
  '5419|dessie': 'Desê-Ethiopia',
  '5419|were ilu': 'Were Ilu-Ethiopia',
  '5486|princeton': 'Princeton-New Jersey',
  '5486|york': 'York-Pennsylvania',
  '5545|rocky mount': 'Knoxville-Tennessee',
  '5548|janakpur': 'Bargaon (Madhya Pradesh & Chhattisgarh)-India',
  '5560|lhasa': 'Lhasa-China',
  '5677|nagpur': 'Nagpur-India',
  '5803|marchand': 'Dessalines-Haiti',
  '5808|bretzenheim': 'Bretzenheim-Germany',
  '5823|marchand': 'Dessalines-Haiti',
  '6118|janakpur': 'Bargaon (Madhya Pradesh & Chhattisgarh)-India',
  '6161|chichijima': 'Tôkyô-Japan',
  '6280|bulawayo': 'Bulawayo-Zimbabwe',
  '6291|papeete': 'Papeete (Metro)-French Polynesia',
  '6515|danville': 'Danville-Virginia',
  '6593|nosy be': 'Andoany-Madagascar',
  '7158|ayan': 'Ayan (56.46,138.18)-Russia',
  '7184|vatican city': 'Roma-Italy',
  '7253|athens': 'Gazi-Greece',
  '7286|al-jazā’ir': 'El-Djazaïr-Algeria',
  '7289|algiers': 'El-Djazaïr-Algeria',
  '7330|makassar': 'Ujungpandang-Indonesia',
  '7334|honolulu': 'Honolulu-Hawaii',
  '7393|saint-pierre': 'Saint-Pierre (Agglomeration)-Reunion',
  '7533|tripoli': 'Tarâbulus-Libya',
  '7558|nouakchott': 'Nouakchott (Agglomeration)-Mauritania',
  '7762|nairobi': 'Nairobi (Agglomeration)-Kenya',
  '7778|bambari': 'Bambari-Central African Republic',
}

let CURATED_CITY_ALIASES: Record<string, string | string[]> = {
  'acre': 'Akko-Israel',
  'agios georgios': 'Argostóli-Greece',
  'aigai': ['Vergína-Greece', 'Aigai-Greece'],
  'akhulgo': 'Untsukul-Russia',
  'al huwaylah': 'Al Khawr-Qatar',
  'al-ittihad': 'Aden-Yemen',
  'al-qata\'i': 'Cairo-Egypt',
  'alamut': 'Qazvîn-Iran',
  'algiers': 'El-Djazaïr-Algeria',
  'al-mansuriya': 'Al Qayrawân-Tunisia',
  'al-mubarraz': 'Mubarraz-Saudi Arabia',
  'almaliq': 'Almalik-China',
  'alrekstad': 'Bergen-Norway',
  'alvheim': 'Munkedal-Sweden',
  'amedu': 'Diyarbakir-Turkey',
  'angkor': 'Siemréab-Cambodia',
  'ani-kamakh': 'Kemah-Turkey',
  'anyam-godo': 'Matam-Senegal',
  'arababni': 'Robe 2-Ethiopia',
  'arcos': 'Arcos de la Frontera-Spain',
  'aror': 'Alor-Pakistan',
  'arzashkun': 'Ercis-Turkey',
  'asben': 'Agadez-Niger',
  'athens': 'Gazi-Greece',
  'avaris': 'Pi-Ramesses-Egypt_2',
  'ba\'h': 'Al-Ganîna-Egypt',
  'babylon': 'Hillah-Iraq',
  'balhaf': 'Cane Emporium-Yemen',
  'bannack': 'Butte-Montana',
  'baosheng': 'Phuc Yen-Vietnam',
  'batu sawar': 'Kota Tinggi-Malaysia',
  'bednore': 'Nagara-India',
  'belgrade': 'Beograd-Serbia',
  'belkhandi': 'Kharora-India',
  'bintan': 'Tanjungpinang-Indonesia',
  'birgu': 'Cospicua-Malta_2',
  'blambangan': 'Banyuwangi-Indonesia',
  'bobovac': 'Visoko-Bosnia and Herzegovina',
  'borg': 'Evjen-Norway',
  'buda': 'Budapest-Hungary',
  'bulibani': 'Goudiry-Senegal',
  'bumbane': 'Umtata-South Africa',
  'burang': 'Purang-China',
  'burg an der wupper': 'Ohligs-Germany',
  'buto': 'Ibtû-Egypt',
  'buzinja': 'Chato-United Republic of Tanzania',
  'byzantium': 'Istanbul-Turkey',
  'caizhou': 'Runan-China',
  'camp victoria': 'Hakha-Myanmar',
  'carisbrooke': 'Newport (Isle of Wight-United Kingdom',
  'chalcis': ['Egriboz-Greece', 'Chalkís-Greece', 'Qinnasrīn-Syria'],
  'chang\'an': 'Xi\'an-China',
  'chargua': 'Chabua-India',
  'chavand': 'Chawand-India',
  'chermin': 'Bharu-Malaysia',
  'chittorgarh': 'Chittaurgarh-India',
  'cidade velha': 'Cidade Velha-Cape Verde',
  'cologne': 'Köln-Germany',
  'compiegne': 'Compiègne-France',
  'compiègne': 'Compiègne-France',
  'constance': 'Konstanz-Germany',
  'constantinople': 'Istanbul-Turkey',
  'copenhagen': 'København [agglom.]-Denmark',
  'ctesiphon': 'Kokhe-Iraq',
  'dali': 'Xiaguan-China',
  'damot': 'Ginchi-Ethiopia',
  'dawaro': 'Mechara-Ethiopia',
  'dessie': 'Desê-Ethiopia',
  'dhu-ghayl': 'Tamna-Yemen',
  'diauehi': 'Gelinpertek-Turkey',
  'dinefwr': 'Llandeilo-United Kingdom',
  'dodong': 'Yongamsanseong-South Korea',
  'dongmo': 'Dunhua-China',
  'durjaya': 'Guwahati-India',
  'episkopi cantonment': 'Episkopi Cantonment-Akrotiri and Dhekelia',
  'famaka': 'Fazogli-Sudan',
  'farim': 'Sârî-Iran',
  'florynka': 'Krynica-Zdrój-Poland',
  'fort christiansborg': 'Accra (Agglomeration)-Ghana',
  'fort james': 'Banjul-The Gambia',
  'fort whipple': 'Prescott-Arizona',
  'frankfurt': ['Frankfurt am Main-Germany', 'Frankfurt an der Oder-Germany'],
  'fürstenberg': 'Donaueschingen-Germany',
  'gahora': 'Chitrakoot Dham-India',
  'garama': 'Jarma-Libya',
  'garh bhawanipur': 'Sankrail-India',
  'garðar': 'Einarsfjordur-Greenland',
  'ghumli': 'Jamjodhpur-India',
  'goran rami': 'Maradi-Niger',
  'gorgan': 'Gorgân-Iran',
  'gudu': 'Sokoto-Nigeria',
  'gunib': 'Rugudja Medieval Gorodishche-Russia',
  'gusu': 'Suzhou (JS-China)-China',
  'gyadam': 'Oda-Ghana',
  'hama': 'Hamâh-Syria',
  'hargeisa': 'Hargeysa-Somalia',
  'hargeysa': 'Hargeysa-Somalia',
  'hariharalaya': 'Roluos-Cambodia',
  'hastinapur': 'Hastinapura-India',
  'helgoland': 'Wangerooge-Germany',
  'henneberg': 'Meiningen-Germany',
  'heraclea by latmus': 'Söke-Turkey',
  'hsatung': 'Hsi Hseng-Myanmar',
  'huaca del sol': 'Trujillo-Peru',
  'ibara': 'Ihosy-Madagascar',
  'ikkeri': 'Sagar (Tamil Nadu & Kerala & Karnataka)-India',
  'imakia': 'Pavlodar-Kazakhstan',
  'imu': 'Kom el-Hisn-Egypt',
  'ipito': 'Lupa Tingatinga-United Republic of Tanzania',
  'ishtunda': 'Kozan-Turkey',
  'istakhr': 'Marv Dasht-Iran',
  'ix': 'Llívia-Spain',
  'jarin': 'Suakin-Sudan',
  'jath': 'Bijapur-India',
  'jeju city': 'Cheju-South Korea',
  'jericho': 'Arîhâ-Palestine',
  'jolbon': 'Wunvshanshancheng-China',
  'kaga': 'Damaturu-Nigeria',
  'kandapurpura': 'Tra Kieu-Vietnam',
  'karaj abi dulaf': 'Karaj-Iran_2',
  'kasanze': 'Cuilo-Angola',
  'kauda': 'Heiban-Sudan',
  'kedah': 'Kuala Kedah-Malaysia',
  'keke': 'Mopti-Mali',
  'kekeya': 'Mohuwala-Pakistan',
  'keladi': 'Sagar (Tamil Nadu & Kerala & Karnataka)-India',
  'kem': 'Yuzhnyy-Russia_15',
  'khachen': 'Xankəndi-Azerbaijan (2)',
  'khaspur': 'Silchar-India',
  'khiching': 'Raruan-India',
  'kilwa kisiwani': 'Kilwa-Tanzania',
  'kinguele': 'Cabinda-Angola',
  'kirjasalo': 'Parikanmyaki-Russia',
  'kota bukit meriam': 'Kampong Merbok-Malaysia',
  'kota bukit pinang': 'Alor Setar-Malaysia',
  'kota indera kayangan': 'Kangar-Malaysia',
  'kota jelasin': 'Bharu-Malaysia',
  'kota kubang labu': 'Bharu-Malaysia',
  'kota lama kanan': 'Kuala Kangsar-Malaysia',
  'kota naga': 'Alor Setar-Malaysia',
  'kota sena': 'Kangar-Malaysia',
  'kota siputeh': 'Kangar-Malaysia',
  'kota sungai emas': 'Kampung Sungei Mas-Malaysia',
  'kotte': 'Colombo-Sri Lanka',
  'koukou': 'Timizart-Algeria',
  'kummanni': 'Comana-Turkey',
  'kunulua': ['Antakya-Turkey', 'Alalaḫ-Syria'],
  'kurdava': 'Doğubayazıt-Turkey',
  'kussara': 'Kussarayi-Turkey',
  'kutai lama': 'Kutai Kartanegara-Indonesia',
  'kwande': 'Kouandé-Benin',
  'laiza': 'Wejai-Myanmar',
  'lakhiarviro': 'Bhuj-India',
  'laqi': 'Dayr az Zawr-Syria',
  'laur': 'Leora-Bangladesh',
  'lawa': 'Sardargarh-India',
  'lay kay kaw': 'Kawkareik-Myanmar',
  'lingga': 'Daik Lingga-Indonesia',
  'lisbon': 'Lisbon-Portugal',
  'loilong': 'Pinka-Myanmar',
  'louieville': 'Schoemansdal-South Africa',
  'lugdunum': 'Lyon-France',
  'lyangalile': 'Chala-United Republic of Tanzania',
  'malkhed': 'Manyakheta-India',
  'marchand': 'Dessalines-Haiti',
  'mathrafal': 'Carneddau site 1-United Kingdom',
  'mayurakhandi': 'Nashik-India',
  'milan': 'Milano-Italy',
  'milano': 'Milano-Italy',
  'mobye': 'Saungkan-Myanmar',
  'mong yang': 'Mong Yang-Myanmar',
  'mong yai': 'Panghku-Myanmar',
  'mongpai': 'Saungkan-Myanmar',
  'monsol': 'Abala (2)-Republic of the Congo',
  'monte alban': 'Oaxaca de Juárez-Mexico',
  'monte albán': 'Oaxaca de Juárez-Mexico',
  'moscow': 'Moscow-Russia',
  'mossurize': 'Espungabera sede-Mozambique',
  'mpemba kasi': 'Mbanza Pemba-Angola',
  'muhambwe': 'Makere-United Republic of Tanzania',
  'mumocheng': 'Mutoucheng-China',
  'musri': 'Tınazdere-Turkey',
  'mutondo': 'Kaoma-Zambia',
  'myinsaing': 'Kyaukse-Myanmar',
  'nangazizi': 'Isiro-Democratic Republic of the Congo',
  'naxos': ['Grotta, Naxos-Greece', 'Giardini-Naxos-Italy'],
  'nieuw vlissingen': 'Plymouth-Trinidad and Tobago',
  'nishijin': 'Kyôto-Japan',
  'nosy be': 'Andoany-Madagascar',
  'nuestra señora de la asunción': 'Asunción-Paraguay',
  'odrysia': 'Plovdiv-Bulgaria',
  'old agartala': 'Agartala-India',
  'oréfondé': 'Matam-Senegal',
  'ötüken': 'Kharkhorin-Mongolia',
  'pangna': 'Sundarnagar-India',
  'paramaribo': 'Blauwgrond-Suriname',
  'pazooka': 'Aşağıyanıktaş-Turkey',
  'phoenix': ['Los Hornos-Arizona', 'Mesa-Arizona'],
  'pinlaung': 'Pinka-Myanmar',
  'pinya': 'Pinka-Myanmar',
  'prapratna': 'Bar-Montenegro',
  'prozorovo': "Ves'jegonsk-Russia",
  'purang': 'Purang-China',
  'purificación': 'Salto-Uruguay',
  'pushkari': 'Umarkot-India',
  'pyinsa': 'Mrauk U-Myanmar',
  'qal\'at al-bahrain': 'Manama-Bahrain',
  'quanqiu': 'Dabuzi-China',
  'rabdentse': 'Gyalshing-India',
  'rajgir': ['Rajgir-India', 'Rajgarh-India'],
  'rajouri': 'Rajauri-India',
  'ramavati': 'Gaur-India',
  'raqqada': 'Al Qayrawân-Tunisia',
  'ratnapur': 'Sibsagar-India',
  'rhodes': 'Ródos-Greece',
  'rome': 'Roma-Italy',
  'rooigrond': 'Mmabatho-South Africa',
  'ruad': 'Arwad-Syria',
  'samka': 'Pongpe-Myanmar',
  'samprangan': 'Gianyar-Indonesia',
  'sanahin': 'Alaverdi-Armenia',
  'sangatanga': 'Port-Gentil-Gabon_2',
  'saranpaul': 'Sarankhapner-Russia',
  'save': 'Espungabera sede-Mozambique',
  'sayong pinang': 'Kota Tinggi-Malaysia',
  'schaumburg': 'Rinteln-Germany',
  'sebe': 'Aného-Togo',
  'seleucia on the tigris': 'Kokhe-Iraq',
  'shahbulag': 'Sahbulaq-Azerbaijan',
  'sheleshpanovo': 'Shayma-Russia',
  'shemshara': 'T. Shimshara-Iraq',
  'shigatse': 'Shigatse-China',
  'siang': 'Tobadak-Indonesia',
  'sit': 'Klimantino-Russia',
  'sonid right banner': 'Saihan Tal-China',
  'soontagana': 'Rootsi-Estonia',
  'spangereid': 'Lindesnes-Norway',
  'srei santhor': 'Phumi Srei Sovong-Cambodia',
  'srey santhor': 'Phumi Srei Sovong-Cambodia',
  'stari ras': 'Novi Pazar-Serbia',
  'sugorye': 'Belozersk-Russia',
  'sunsana': ['Kita-Mali', 'Tembedra-Mauritania'],
  'suru': 'Shura-Syria_2',
  'swarnagiri': 'Sadiya-India',
  'tara (midhe)': 'Trim-Ireland_2',
  'tarhuntassa': 'Karaman-Turkey',
  'the hague': "Gravenhage, 's--Netherlands",
  'thebes': ['Thebes-Greece', 'Uqsur, Al--Egypt'],
  'toon': 'Hargeysa-Somalia',
  'turaida': 'Sigulda-Latvia',
  'turin': 'Turin-Italy',
  'ugarit': 'Burj al Qasab-Syria',
  'ustanali': 'Calhoun-Georgia',
  'vatican city': 'Roma-Italy',
  'venice': 'Venice-Italy',
  'vesali': 'Mrauk U-Myanmar',
  'viet bac': 'Thái Nguyên-Vietnam',
  'virapura': 'Phan Rang-Vietnam',
  'vyadhapura': 'Phumi Phnum Angkor Borei-Cambodia',
  'walale': 'Walalah-Ethiopia',
  'washukanni': 'Rass El Ein-Syria',
  'washington-on-the-brazos': 'Brenham-Texas',
  'watugaluh': 'Jombang-Indonesia_2',
  'were ilu': 'Were Ilu-Ethiopia',
  'wiang kum kam': 'Chiang Mai-Thailand',
  'wuwei': 'Wuwei-China',
  'xibaipo': 'Pingshan-China',
  'yadare': 'Jima-Ethiopia',
  'yuksom': 'Gyalshing-India',
  'zamindawar': 'Qala-i-Hazâr Qadam-Afghanistan',
  'zhaoge': 'Qixian_Henan-China',
  'zhaoqing': 'Zhaoqing-China_2',
  'zhenxun': 'Gongyi-China',
  'ziegenhain': 'Schwalmstadt-Germany',
  'zubarah': "Qal'at Murayr-Qatar",
  'þingvellir': 'Grímsnes- og Grafningshreppur-Iceland',
}

let SINGLE_HIST_YEAR_NONE_VAL = -32768

/**
 * Normalises a display name by transliterating special letters and stripping parenthetical tags and diacritics.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
function foldName (arg0_str: string): string {
  //Convert from parameters
  let raw_str = arg0_str

  //Guard clauses
  if (!raw_str)
    return ''

  //Declare local instance variables
  let cleaned: string

  //Function body
  cleaned = String(raw_str)
    .replace(/\(.*?\)/g, '')
    .replace(/['’‘`´^ʻʼʾʿ]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'Oe')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'Ae')
    .replace(/þ/g, 'th')
    .replace(/Þ/g, 'Th')
    .replace(/ð/g, 'd')
    .replace(/Ð/g, 'D')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/ø/g, 'o')
    .replace(/Ø/g, 'O')
    .replace(/ß/g, 'ss')
    .replace(/ə/g, 'a')
    .replace(/Ə/g, 'A')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  //Return statement
  return cleaned
}

/**
 * Produces a spaceless compacted alphanumeric key from `foldName` for uniform comparison of spaced/hyphenated names.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
function compactName (arg0_str: string): string {
  //Convert from parameters
  let raw_str = arg0_str

  //Return statement
  return foldName(raw_str).replace(/\s+/g, '')
}

/**
 * Produces a coarse phonetic/inflectional stem for secondary fuzzy matching.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
function phoneticFold (arg0_str: string): string {
  //Convert from parameters
  let folded = foldName(arg0_str)

  //Guard clauses
  if (!folded)
    return ''

  //Declare local instance variables
  let out_parts: string[] = []
  let parts = folded.split(' ')

  //Function body
  for (let i = 0; i < parts.length; i++) {
    let w = parts[i]
      .replace(/ae/g, 'a')
      .replace(/oe/g, 'o')
      .replace(/ue/g, 'u')
      .replace(/au/g, 'o')
      .replace(/ph/g, 'f')
      .replace(/gh/g, 'g')
      .replace(/kh/g, 'k')
      .replace(/th/g, 't')
      .replace(/dh/g, 'd')
      .replace(/sh/g, 's')
      .replace(/ch/g, 'k')
      .replace(/c/g, 'k')
      .replace(/q/g, 'k')
      .replace(/z/g, 's')
      .replace(/j/g, 'g')
      .replace(/w/g, 'v')
      .replace(/x/g, 'k')
      .replace(/y/g, 'i')
      .replace(/(.)\1+/g, '$1')

    if (w.length >= 6)
      w = w.replace(/(oy|ou|os|us|on|um)$/, '')
    if (w.length >= 5)
      w = w.replace(/(a|e)$/, '')
    if (w)
      out_parts.push(w)
  }

  //Return statement
  return out_parts.join(' ')
}

/**
 * Computes bounded Levenshtein distance between two short strings.
 *
 * @param {string} arg0_a
 * @param {string} arg1_b
 * @param {number} arg2_max_dist
 *
 * @returns {number}
 */
function editDistanceBounded (arg0_a: string, arg1_b: string, arg2_max_dist: number): number {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b
  let max_dist = arg2_max_dist

  //Guard clauses
  if (a === b)
    return 0
  if (Math.abs(a.length - b.length) > max_dist)
    return max_dist + 1

  //Declare local instance variables
  let curr = new Array<number>(b.length + 1)
  let prev = new Array<number>(b.length + 1)

  //Function body
  for (let x = 0; x <= b.length; x++)
    prev[x] = x

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    let row_min = curr[0]
    for (let x = 1; x <= b.length; x++) {
      let cost = a[i - 1] === b[x - 1] ? 0 : 1
      let val = Math.min(prev[x] + 1, curr[x - 1] + 1, prev[x - 1] + cost)
      curr[x] = val
      if (val < row_min)
        row_min = val
    }
    if (row_min > max_dist)
      return max_dist + 1
    for (let x = 0; x <= b.length; x++)
      prev[x] = curr[x]
  }

  //Return statement
  return prev[b.length]
}

/**
 * Checks whether a single linear ring contains `[lon, lat]` using ray casting.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[][]} arg2_ring
 *
 * @returns {boolean}
 */
function pointInRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): boolean {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring

  //Declare local instance variables
  let inside = false

  //Function body
  for (let i = 0, x = ring.length - 1; i < ring.length; x = i++) {
    let xi = ring[i][0]
    let xj = ring[x][0]
    let yi = ring[i][1]
    let yj = ring[x][1]
    let intersect = ((yi > lat) !== (yj > lat)) &&
      (lon < ((xj - xi)*(lat - yi))/(yj - yi) + xi)
    if (intersect)
      inside = !inside
  }

  //Return statement
  return inside
}

/**
 * Computes minimum Euclidean vertex distance from `[lon, lat]` to an outer ring.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[][]} arg2_ring
 *
 * @returns {number}
 */
function minDistToRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): number {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring

  //Declare local instance variables
  let min_d = Infinity

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let d = Math.hypot(ring[i][0] - lon, ring[i][1] - lat)
    if (d < min_d)
      min_d = d
  }

  //Return statement
  return min_d
}

/**
 * Computes `[min_lon, min_lat, max_lon, max_lat]` bounding box for a single coordinate ring.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {[number, number, number, number]}
 */
function getRingBBox (arg0_ring: number[][]): [number, number, number, number] {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let max_lat = -Infinity
  let max_lon = -Infinity
  let min_lat = Infinity
  let min_lon = Infinity

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let pt = ring[i]
    if (!Array.isArray(pt) || pt.length < 2)
      continue
    if (pt[0] < min_lon)
      min_lon = pt[0]
    if (pt[0] > max_lon)
      max_lon = pt[0]
    if (pt[1] < min_lat)
      min_lat = pt[1]
    if (pt[1] > max_lat)
      max_lat = pt[1]
  }

  //Return statement
  return [min_lon, min_lat, max_lon, max_lat]
}

/**
 * Extracts polygon ring structures with per-ring and per-hole bounding boxes from raw Naissance geometry objects.
 *
 * @param {any} arg0_geom
 * @param {RingEntry[]} arg1_out
 *
 * @returns {void}
 */
function collectRingsFromGeometry (arg0_geom: any, arg1_out: RingEntry[]): void {
  //Convert from parameters
  let geom = arg0_geom
  let out = arg1_out

  //Guard clauses
  if (!geom || typeof geom !== 'object')
    return

  //Function body
  let pushPolygonCoords = function (arg0_poly: number[][][]): void {
    if (!Array.isArray(arg0_poly) || arg0_poly.length === 0 || !Array.isArray(arg0_poly[0]) || arg0_poly[0].length < 3)
      return
    let bbox = getRingBBox(arg0_poly[0])
    let holes: HoleEntry[] = []

    for (let i = 1; i < arg0_poly.length; i++) {
      let h_ring = arg0_poly[i]
      if (!Array.isArray(h_ring) || h_ring.length < 3)
        continue
      let hb = getRingBBox(h_ring)
      if (hb[0] <= hb[2] && hb[1] <= hb[3])
        holes.push({ bbox: hb, ring: h_ring, span: Math.max(hb[2] - hb[0], hb[3] - hb[1]) })
    }

    if (bbox[0] <= bbox[2] && bbox[1] <= bbox[3])
      out.push({ bbox, holes, outer: arg0_poly[0] })
  }

  if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
    pushPolygonCoords(geom.coordinates)
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (let i = 0; i < geom.coordinates.length; i++)
      pushPolygonCoords(geom.coordinates[i])
  } else if (geom.type === 'Feature' && geom.geometry) {
    collectRingsFromGeometry(geom.geometry, out)
  } else if (geom.type === 'FeatureCollection' && Array.isArray(geom.features)) {
    for (let i = 0; i < geom.features.length; i++)
      collectRingsFromGeometry(geom.features[i], out)
  } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
    for (let i = 0; i < geom.geometries.length; i++)
      collectRingsFromGeometry(geom.geometries[i], out)
  } else if (geom.geometry) {
    collectRingsFromGeometry(geom.geometry, out)
  }
}

/**
 * Streams `data/atlas/atlas_defacto.naissance` once and indexes real polygon rings per state ID.
 *
 * @param {Set<number>} arg0_needed_ids
 *
 * @returns {Map<number, StatePolygonRecord>}
 */
function buildStatePolygonIndex (arg0_needed_ids: Set<number>): Map<number, StatePolygonRecord> {
  //Convert from parameters
  let needed_ids = arg0_needed_ids

  //Declare local instance variables
  let buf = Buffer.alloc(8*1024*1024)
  let file_path = path.resolve('data/atlas/atlas_defacto.naissance')
  let result = new Map<number, StatePolygonRecord>()

  //Guard clauses
  if (!fs.existsSync(file_path))
    return result

  //Function body
  let fd = fs.openSync(file_path, 'r')
  let file_size = fs.statSync(file_path).size
  let leftover = ''
  let pos = 0

  let processLine = function (arg0_raw_line: string): void {
    let line = arg0_raw_line.trim()
    if (!line || line === '{' || line === '}' || line.startsWith('"map_settings":'))
      return
    if (line.endsWith(','))
      line = line.slice(0, -1)
    let colon_idx = line.indexOf('":')
    if (colon_idx === -1)
      return

    let sid = Number(line.slice(1, colon_idx))
    if (!needed_ids.has(sid))
      return

    let ent: any
    try {
      ent = JSON.parse(line.slice(colon_idx + 2))
    } catch {
      return
    }
    if (!ent || ent.class_name !== 'GeometryPolygon')
      return

    let parsed_kfs = parseNaissanceKeyframes(ent)
    if (!parsed_kfs)
      return

    let frames: PolyKeyframe[] = []
    let max_ring_span = 0
    let sum_lat = 0
    let sum_lon = 0
    let vertex_count = 0

    for (let i = 0; i < parsed_kfs.sorted_ts.length; i++) {
      let ts = parsed_kfs.sorted_ts[i]
      let val = parsed_kfs.kf_map.get(ts)
      if (!val || !val[0])
        continue
      let rings: RingEntry[] = []
      collectRingsFromGeometry(val[0], rings)
      if (rings.length === 0)
        continue

      for (let x = 0; x < rings.length; x++) {
        let rb = rings[x].bbox
        let r_span = Math.max(rb[2] - rb[0], rb[3] - rb[1])
        if (r_span > max_ring_span)
          max_ring_span = r_span
        for (let y = 0; y < rings[x].outer.length; y++) {
          sum_lon += rings[x].outer[y][0]
          sum_lat += rings[x].outer[y][1]
          vertex_count++
        }
      }

      let date_obj = UfDate.convertTimestampToDate(ts)
      let end_frac = (i + 1 < parsed_kfs.sorted_ts.length)
        ? UfDate.toFractionalYear(UfDate.convertTimestampToDate(parsed_kfs.sorted_ts[i + 1]))
        : Infinity
      let y_frac = UfDate.toFractionalYear(date_obj)
      frames.push({ end_frac, rings, year_frac: y_frac })
    }

    if (frames.length > 0)
      result.set(sid, { frames, max_ring_span, sum_lat, sum_lon, vertex_count })
  }

  while (pos < file_size) {
    let bytes_to_read = Math.min(buf.length, file_size - pos)
    let bytes_read = fs.readSync(fd, buf, 0, bytes_to_read, pos)
    pos += bytes_read

    let chunk = leftover + buf.toString('utf-8', 0, bytes_read)
    let last_nl = chunk.lastIndexOf('\n')
    if (last_nl === -1) {
      leftover = chunk
      continue
    }
    let lines = chunk.slice(0, last_nl).split('\n')
    leftover = chunk.slice(last_nl + 1)
    for (let i = 0; i < lines.length; i++)
      processLine(lines[i])
  }
  if (leftover.trim().length > 0)
    processLine(leftover)

  fs.closeSync(fd)

  //Return statement
  return result
}

/**
 * Evaluates a point against a slice of polygon keyframes, treating small lake/island holes (`span <= 0.65°`) as interior.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {PolyKeyframe[]} arg2_frames
 *
 * @returns {{ dist: number; inside: boolean }}
 */
function evaluatePointAgainstFrames (
  arg0_lon: number,
  arg1_lat: number,
  arg2_frames: PolyKeyframe[]
): { dist: number; inside: boolean } {
  //Convert from parameters
  let frames = arg2_frames
  let lat = arg1_lat
  let lon = arg0_lon

  //Declare local instance variables
  let min_dist = Infinity

  //Function body
  for (let i = 0; i < frames.length; i++) {
    let rings = frames[i].rings
    for (let x = 0; x < rings.length; x++) {
      let r = rings[x]
      let rb = r.bbox
      if (lon >= rb[0] && lon <= rb[2] && lat >= rb[1] && lat <= rb[3]) {
        if (pointInRing(lon, lat, r.outer)) {
          let in_large_hole = false
          for (let y = 0; y < r.holes.length; y++) {
            let h = r.holes[y]
            let hb = h.bbox
            if (lon >= hb[0] && lon <= hb[2] && lat >= hb[1] && lat <= hb[3] && pointInRing(lon, lat, h.ring)) {
              if (h.span <= 0.65)
                return { dist: 0, inside: true }
              in_large_hole = true
              let hole_d = minDistToRing(lon, lat, h.ring)
              if (hole_d < min_dist)
                min_dist = hole_d
              break
            }
          }
          if (!in_large_hole)
            return { dist: 0, inside: true }
        }
      }
      let d_box_lon = lon < rb[0] ? (rb[0] - lon) : (lon > rb[2] ? (lon - rb[2]) : 0)
      let d_box_lat = lat < rb[1] ? (rb[1] - lat) : (lat > rb[3] ? (lat - rb[3]) : 0)
      let lower_bound = Math.hypot(d_box_lon, d_box_lat)
      if (lower_bound < min_dist) {
        let d = minDistToRing(lon, lat, r.outer)
        if (d < min_dist)
          min_dist = d
      }
    }
  }

  //Return statement
  return { dist: min_dist, inside: false }
}

/**
 * Evaluates a point against a state's real `.naissance` polygons (falling back to `states.json` bbox only if missing),
 * preserving separate active-era vs any-era interior/distance metrics so out-of-era hits never mask active capitals.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {StatePolygonRecord | undefined} arg2_poly_rec
 * @param {[number, number, number, number] | undefined} arg3_fallback_bbox
 * @param {number} arg4_start_frac
 * @param {number} arg5_stop_frac
 *
 * @returns {{ active_dist: number; active_inside: boolean; any_dist: number; any_inside: boolean }}
 */
function evaluatePointAgainstState (
  arg0_lon: number,
  arg1_lat: number,
  arg2_poly_rec: StatePolygonRecord | undefined,
  arg3_fallback_bbox: [number, number, number, number] | undefined,
  arg4_start_frac: number,
  arg5_stop_frac: number
): { active_dist: number; active_inside: boolean; any_dist: number; any_inside: boolean } {
  //Convert from parameters
  let fallback_bbox = arg3_fallback_bbox
  let lat = arg1_lat
  let lon = arg0_lon
  let poly_rec = arg2_poly_rec
  let start_frac = arg4_start_frac
  let stop_frac = arg5_stop_frac

  //Function body
  if (poly_rec && poly_rec.frames.length > 0) {
    let active_frames: PolyKeyframe[] = []
    for (let i = 0; i < poly_rec.frames.length; i++) {
      let fr = poly_rec.frames[i]
      if (fr.year_frac <= stop_frac + 5 && fr.end_frac >= start_frac - 5)
        active_frames.push(fr)
    }
    let frames_to_check = active_frames.length > 0 ? active_frames : poly_rec.frames
    let act_ev = evaluatePointAgainstFrames(lon, lat, frames_to_check)

    if (act_ev.inside || act_ev.dist <= 2.5 || active_frames.length === 0 || active_frames.length === poly_rec.frames.length) {
      //Return statement
      return {
        active_dist: act_ev.dist,
        active_inside: act_ev.inside,
        any_dist: act_ev.dist,
        any_inside: act_ev.inside,
      }
    }

    let any_ev = evaluatePointAgainstFrames(lon, lat, poly_rec.frames)

    //Return statement
    return {
      active_dist: act_ev.dist,
      active_inside: false,
      any_dist: Math.min(act_ev.dist, any_ev.dist),
      any_inside: any_ev.inside,
    }
  }

  if (!fallback_bbox || fallback_bbox.length < 4)
    return { active_dist: 0, active_inside: true, any_dist: 0, any_inside: true }

  let dx = lon < fallback_bbox[0] ? (fallback_bbox[0] - lon) : (lon > fallback_bbox[2] ? (lon - fallback_bbox[2]) : 0)
  let dy = lat < fallback_bbox[1] ? (fallback_bbox[1] - lat) : (lat > fallback_bbox[3] ? (lat - fallback_bbox[3]) : 0)
  let dist = Math.hypot(dx, dy)

  //Return statement
  return { active_dist: dist, active_inside: dist === 0, any_dist: dist, any_inside: dist === 0 }
}

/**
 * Appends a value to an array-valued Map bucket.
 *
 * @param {Map<string, T[]>} arg0_map
 * @param {string} arg1_key
 * @param {T} arg2_val
 *
 * @returns {void}
 */
function pushMapBucket<T> (arg0_map: Map<string, T[]>, arg1_key: string, arg2_val: T): void {
  //Convert from parameters
  let bucket_key = arg1_key
  let map = arg0_map
  let val = arg2_val

  //Guard clauses
  if (!bucket_key)
    return

  //Declare local instance variables
  let arr = map.get(bucket_key)

  //Function body
  if (!arr) {
    arr = []
    map.set(bucket_key, arr)
  }
  arr.push(val)
}

/**
 * Builds Stadestér 2.0 settlement records, folded/compact search indexes, and a 1° spatial grid.
 *
 * @returns {{ alias_idx: Map<string, number[]>; compact_hist_idx: Map<string, HistIndexEntry[]>; compact_key_city_idx: Map<string, number[]>; compact_name_idx: Map<string, number[]>; compact_other_idx: Map<string, number[]>; exact_key_map: Map<string, number>; hist_idx: Map<string, HistIndexEntry[]>; key_city_idx: Map<string, number[]>; name_idx: Map<string, number[]>; other_idx: Map<string, number[]>; phonetic_idx: Map<string, number[]>; records: SettlementRecord[]; spatial_grid: Map<string, number[]> }}
 */
function buildSettlementIndex (): {
  alias_idx: Map<string, number[]>
  compact_hist_idx: Map<string, HistIndexEntry[]>
  compact_key_city_idx: Map<string, number[]>
  compact_name_idx: Map<string, number[]>
  compact_other_idx: Map<string, number[]>
  exact_key_map: Map<string, number>
  hist_idx: Map<string, HistIndexEntry[]>
  key_city_idx: Map<string, number[]>
  name_idx: Map<string, number[]>
  other_idx: Map<string, number[]>
  phonetic_idx: Map<string, number[]>
  records: SettlementRecord[]
  spatial_grid: Map<string, number[]>
} {
  //Declare local instance variables
  let alias_idx = new Map<string, number[]>()
  let compact_hist_idx = new Map<string, HistIndexEntry[]>()
  let compact_key_city_idx = new Map<string, number[]>()
  let compact_name_idx = new Map<string, number[]>()
  let compact_other_idx = new Map<string, number[]>()
  let exact_key_map = new Map<string, number>()
  let hist_idx = new Map<string, HistIndexEntry[]>()
  let key_city_idx = new Map<string, number[]>()
  let man_dir = path.resolve('data/stadester/stadester_2.0/city_metadata')
  let man_path = path.join(man_dir, 'city_metadata_manifest.json')
  let meta_manifest: any
  let name_idx = new Map<string, number[]>()
  let other_idx = new Map<string, number[]>()
  let phonetic_idx = new Map<string, number[]>()
  let records: SettlementRecord[] = []
  let spatial_grid = new Map<string, number[]>()
  let store = loadBinaryStore('stadester_2.0')

  //Guard clauses
  if (!store)
    throw new Error('Failed to load stadester_2.0 binary store')

  //Function body
  for (let i = 0; i < store.count; i++) {
    let key = readPackedString(store.key_buf, store.key_offsets, i)
    if (!key)
      continue

    let country = readPackedString(store.country_buf, store.country_offsets, i)
    let name = readPackedString(store.name_buf, store.name_offsets, i)
    let other_raw = readPackedString(store.other_buf, store.other_offsets, i)
    let other_names = other_raw ? other_raw.split('\x1f').filter(Boolean) : []
    let hist_spans: Array<{ name: string; start_frac: number; stop_frac: number }> = []
    let h_len = store.hist_city_len[i]
    let h_off = store.hist_city_off[i]

    if (h_len > 0) {
      for (let x = 0; x < h_len; x++) {
        let h_name = readPackedString(store.hist_name_buf, store.hist_name_off, h_off + x)
        let h_start = store.hist_year_frac[h_off + x]
        let h_stop = (x + 1 < h_len) ? store.hist_year_frac[h_off + x + 1] : 2026
        if (h_name)
          hist_spans.push({ name: h_name, start_frac: h_start, stop_frac: h_stop })
      }
    } else if (store.single_hist_year[i] !== SINGLE_HIST_YEAR_NONE_VAL && name) {
      hist_spans.push({ name, start_frac: store.single_hist_year[i], stop_frac: 2026 })
    }

    let rec_idx = records.length
    let rec: SettlementRecord = {
      country,
      hist_spans,
      idx: rec_idx,
      is_agglomeration: /\[agglom\.\]|\[stad\]|\(agglomeration\??\)|\(metro\)/i.test(key) || /\(agglomeration\??\)|\(metro\)/i.test(name),
      is_cap_tier: false,
      is_ghsl: (store.flags[i] & FLAG_IS_GHSL) !== 0,
      key,
      lat: Number(store.lat[i]),
      lon: Number(store.lon[i]),
      max_pop: Number(store.max_pop[i]) || 0,
      max_year: Number(store.max_year[i]) || 2026,
      min_year: Number(store.min_year[i]) || -10000,
      name,
      other_names,
    }
    records.push(rec)
    exact_key_map.set(key, rec_idx)
    exact_key_map.set(key.toLowerCase(), rec_idx)
  }

  if (fs.existsSync(man_path)) {
    meta_manifest = JSON.parse(fs.readFileSync(man_path, 'utf-8'))
    let shards = Array.isArray(meta_manifest.shards) ? meta_manifest.shards : []
    for (let i = 0; i < shards.length; i++) {
      let sh = shards[i]
      let sh_path = path.join(man_dir, sh.file)
      if (!fs.existsSync(sh_path))
        continue
      let is_cap = sh.key === 'CAPITALS' || sh.file === '00_capitals.json'
      let arr = JSON.parse(fs.readFileSync(sh_path, 'utf-8'))
      if (!Array.isArray(arr))
        continue

      for (let x = 0; x < arr.length; x++) {
        let m = arr[x]
        if (!m || !m.key)
          continue
        let r_idx = exact_key_map.get(m.key)
        if (r_idx === undefined)
          continue
        let rec = records[r_idx]
        if (is_cap)
          rec.is_cap_tier = true
        if (Array.isArray(m.coords) && m.coords.length >= 2) {
          let lng_n = Number(m.coords[0])
          let lat_n = Number(m.coords[1])
          if (Number.isFinite(lng_n) && Number.isFinite(lat_n)) {
            rec.lon = lng_n
            rec.lat = lat_n
          }
        }
        if (Array.isArray(m.other_names)) {
          for (let y = 0; y < m.other_names.length; y++) {
            let on = String(m.other_names[y] || '').trim()
            if (on && !rec.other_names.includes(on))
              rec.other_names.push(on)
          }
        }
        if (Array.isArray(m.historical_names) && m.historical_names.length > 0) {
          let parsed_hist: Array<{ name: string; start_frac: number; stop_frac: number }> = []
          let raw_hist = [...m.historical_names].sort((arg0_a, arg1_b) => {
            return parseYearMonthDay(arg0_a.date).year_frac - parseYearMonthDay(arg1_b.date).year_frac
          })
          for (let y = 0; y < raw_hist.length; y++) {
            let h = raw_hist[y]
            if (!h || !h.name || !h.date)
              continue
            let st_f = parseYearMonthDay(h.date).year_frac
            let sp_f = (y + 1 < raw_hist.length && raw_hist[y + 1]?.date)
              ? parseYearMonthDay(raw_hist[y + 1].date).year_frac
              : 2026
            parsed_hist.push({ name: String(h.name).trim(), start_frac: st_f, stop_frac: sp_f })
          }
          if (parsed_hist.length > 0)
            rec.hist_spans = parsed_hist
        }
      }
    }
  }

  for (let i = 0; i < records.length; i++) {
    let rec = records[i]
    let cell_k = `${Math.floor(rec.lon)}_${Math.floor(rec.lat)}`
    pushMapBucket(spatial_grid, cell_k, i)

    let folded_name = foldName(rec.name)
    let compact_n = compactName(rec.name)
    if (folded_name) {
      pushMapBucket(name_idx, folded_name, i)
      pushMapBucket(phonetic_idx, phoneticFold(rec.name), i)
    }
    if (compact_n)
      pushMapBucket(compact_name_idx, compact_n, i)

    let stem_name = normalizeCapitalNameStem(rec.name)
    if (stem_name)
      pushMapBucket(alias_idx, stem_name, i)
    let alias_name = normalizeCityAlias(rec.name)
    if (alias_name)
      pushMapBucket(alias_idx, alias_name, i)

    for (let x = 0; x < rec.hist_spans.length; x++) {
      let hs = rec.hist_spans[x]
      let fh = foldName(hs.name)
      let ch = compactName(hs.name)
      if (fh) {
        pushMapBucket(hist_idx, fh, { idx: i, start_frac: hs.start_frac, stop_frac: hs.stop_frac })
        pushMapBucket(phonetic_idx, phoneticFold(hs.name), i)
      }
      if (ch)
        pushMapBucket(compact_hist_idx, ch, { idx: i, start_frac: hs.start_frac, stop_frac: hs.stop_frac })
      let sh = normalizeCapitalNameStem(hs.name)
      if (sh)
        pushMapBucket(alias_idx, sh, i)
      let ah = normalizeCityAlias(hs.name)
      if (ah)
        pushMapBucket(alias_idx, ah, i)
    }

    for (let x = 0; x < rec.other_names.length; x++) {
      let on = rec.other_names[x]
      let fo = foldName(on)
      let co = compactName(on)
      if (fo) {
        pushMapBucket(other_idx, fo, i)
        pushMapBucket(phonetic_idx, phoneticFold(on), i)
      }
      if (co)
        pushMapBucket(compact_other_idx, co, i)
      let so = normalizeCapitalNameStem(on)
      if (so)
        pushMapBucket(alias_idx, so, i)
      let ao = normalizeCityAlias(on)
      if (ao)
        pushMapBucket(alias_idx, ao, i)
    }

    let base_k = rec.key.replace(/(?:_\d+|\s*\(\d+\))+$/, '').trim()
    let country_suf = rec.country ? `-${rec.country.trim()}` : ''
    let key_city = base_k
    if (country_suf && base_k.toLowerCase().endsWith(country_suf.toLowerCase())) {
      key_city = base_k.slice(0, base_k.length - country_suf.length)
    } else {
      let last_dash = base_k.lastIndexOf('-')
      if (last_dash > 0)
        key_city = base_k.slice(0, last_dash)
    }
    key_city = key_city.replace(/\[.*?\]/g, '').trim()

    if (key_city) {
      let fk = foldName(key_city)
      let ck = compactName(key_city)
      if (fk) {
        pushMapBucket(key_city_idx, fk, i)
        pushMapBucket(phonetic_idx, phoneticFold(key_city), i)
      }
      if (ck)
        pushMapBucket(compact_key_city_idx, ck, i)
      let sk = normalizeCapitalNameStem(key_city)
      if (sk)
        pushMapBucket(alias_idx, sk, i)
      let ak = normalizeCityAlias(key_city)
      if (ak)
        pushMapBucket(alias_idx, ak, i)
    }
  }

  //Return statement
  return {
    alias_idx,
    compact_hist_idx,
    compact_key_city_idx,
    compact_name_idx,
    compact_other_idx,
    exact_key_map,
    hist_idx,
    key_city_idx,
    name_idx,
    other_idx,
    phonetic_idx,
    records,
    spatial_grid,
  }
}

/**
 * Gathers all settlement indices near a bounding area using the 1° spatial grid.
 *
 * @param {[number, number, number, number]} arg0_bbox
 * @param {number} arg1_pad
 * @param {Map<string, number[]>} arg2_spatial_grid
 * @param {SettlementRecord[]} arg3_records
 *
 * @returns {number[]}
 */
function getRecordsInBBox (
  arg0_bbox: [number, number, number, number],
  arg1_pad: number,
  arg2_spatial_grid: Map<string, number[]>,
  arg3_records: SettlementRecord[]
): number[] {
  //Convert from parameters
  let bbox = arg0_bbox
  let pad = arg1_pad
  let records = arg3_records
  let spatial_grid = arg2_spatial_grid

  //Declare local instance variables
  let max_x = Math.floor(bbox[2] + pad)
  let max_y = Math.floor(bbox[3] + pad)
  let min_x = Math.floor(bbox[0] - pad)
  let min_y = Math.floor(bbox[1] - pad)
  let res: number[] = []
  let seen = new Set<number>()

  //Function body
  for (let gx = min_x; gx <= max_x; gx++) {
    for (let gy = min_y; gy <= max_y; gy++) {
      let bucket = spatial_grid.get(`${gx}_${gy}`)
      if (!bucket)
        continue
      for (let i = 0; i < bucket.length; i++) {
        let idx = bucket[i]
        if (seen.has(idx))
          continue
        let rec = records[idx]
        if (
          rec.lon >= bbox[0] - pad &&
          rec.lon <= bbox[2] + pad &&
          rec.lat >= bbox[1] - pad &&
          rec.lat <= bbox[3] + pad
        ) {
          seen.add(idx)
          res.push(idx)
        }
      }
    }
  }

  //Return statement
  return res
}

/**
 * Gathers all settlements near a state's real polygon rings (sampling active-era ring bboxes when available).
 *
 * @param {StatePolygonRecord | undefined} arg0_poly_rec
 * @param {[number, number, number, number] | undefined} arg1_fallback_bbox
 * @param {number} arg2_pad
 * @param {Map<string, number[]>} arg3_spatial_grid
 * @param {SettlementRecord[]} arg4_records
 * @param {number} arg5_start_frac
 * @param {number} arg6_stop_frac
 *
 * @returns {number[]}
 */
function getRecordsNearState (
  arg0_poly_rec: StatePolygonRecord | undefined,
  arg1_fallback_bbox: [number, number, number, number] | undefined,
  arg2_pad: number,
  arg3_spatial_grid: Map<string, number[]>,
  arg4_records: SettlementRecord[],
  arg5_start_frac: number,
  arg6_stop_frac: number
): number[] {
  //Convert from parameters
  let fallback_bbox = arg1_fallback_bbox
  let pad = arg2_pad
  let poly_rec = arg0_poly_rec
  let records = arg4_records
  let spatial_grid = arg3_spatial_grid
  let start_frac = arg5_start_frac
  let stop_frac = arg6_stop_frac

  //Declare local instance variables
  let res: number[] = []
  let seen = new Set<number>()

  //Function body
  if (poly_rec && poly_rec.frames.length > 0) {
    let active_frames: PolyKeyframe[] = []
    for (let i = 0; i < poly_rec.frames.length; i++) {
      let fr = poly_rec.frames[i]
      if (fr.year_frac <= stop_frac + 5 && fr.end_frac >= start_frac - 5)
        active_frames.push(fr)
    }
    let frames_to_scan = active_frames.length > 0 ? active_frames : poly_rec.frames

    for (let i = 0; i < frames_to_scan.length; i++) {
      let rings = frames_to_scan[i].rings
      for (let x = 0; x < rings.length; x++) {
        let near_ids = getRecordsInBBox(rings[x].bbox, pad, spatial_grid, records)
        for (let y = 0; y < near_ids.length; y++) {
          let id = near_ids[y]
          if (!seen.has(id)) {
            seen.add(id)
            res.push(id)
          }
        }
      }
    }
    //Return statement
    return res
  }

  if (fallback_bbox && fallback_bbox.length >= 4)
    return getRecordsInBBox(fallback_bbox, pad, spatial_grid, records)

  //Return statement
  return res
}

/**
 * Selects the best Stadestér 2.0 settlement key for one timeline row using actual `.naissance` polygons.
 *
 * @param {number} arg0_state_id
 * @param {StateRecord | undefined} arg1_state
 * @param {StatePolygonRecord | undefined} arg2_poly_rec
 * @param {string} arg3_city
 * @param {number} arg4_start_frac
 * @param {number} arg5_stop_frac
 * @param {ReturnType<typeof buildSettlementIndex>} arg6_index
 *
 * @returns {CandidateMatch | null}
 */
function selectBestKey (
  arg0_state_id: number,
  arg1_state: StateRecord | undefined,
  arg2_poly_rec: StatePolygonRecord | undefined,
  arg3_city: string,
  arg4_start_frac: number,
  arg5_stop_frac: number,
  arg6_index: ReturnType<typeof buildSettlementIndex>
): CandidateMatch | null {
  //Convert from parameters
  let city = arg3_city
  let index = arg6_index
  let poly_rec = arg2_poly_rec
  let start_frac = arg4_start_frac
  let state = arg1_state
  let state_id = arg0_state_id
  let stop_frac = arg5_stop_frac

  //Declare local instance variables
  let arch_re = /\b(cave|shelter|mound|site\s*\d*|ruins?|gorodishche|kurgan|cemetery|tomb|barrow)\b/i
  let bbox = state?.bbox
  let candidate_tier = new Map<number, number>()
  let city_alias = normalizeCityAlias(city)
  let city_compact = compactName(city)
  let city_fold = foldName(city)
  let city_low = city.toLowerCase().trim()
  let city_phon = phoneticFold(city)
  let city_stem = normalizeCapitalNameStem(city)
  let city_stripped_qual = foldName(city.replace(/\s+(city|state|town|fortress|castle|village)$/i, ''))
  let override_key = CURATED_STATE_OVERRIDES[`${state_id}|${city_low}`]
  let span_len = Math.max(1, stop_frac - start_frac)
  let state_name_low = (state?.name || '').toLowerCase().trim()

  //Function body
  if (override_key && index.exact_key_map.has(override_key)) {
    let idx = index.exact_key_map.get(override_key)!
    return { match_tier: 1200000, rec: index.records[idx], score: 2000000, source: 'OVERRIDE' }
  }

  let addTier = function (arg0_idx: number, arg1_tier: number): void {
    let prev = candidate_tier.get(arg0_idx) ?? 0
    if (arg1_tier > prev)
      candidate_tier.set(arg0_idx, arg1_tier)
  }

  let alias_target = CURATED_CITY_ALIASES[city_low]
  if (alias_target) {
    let targets = Array.isArray(alias_target) ? alias_target : [alias_target]
    for (let i = 0; i < targets.length; i++) {
      let idx = index.exact_key_map.get(targets[i])
      if (idx !== undefined)
        addTier(idx, 1050000)
    }
  }

  let addHistHits = function (arg0_hits: HistIndexEntry[] | undefined): void {
    if (!arg0_hits)
      return
    for (let i = 0; i < arg0_hits.length; i++) {
      let h = arg0_hits[i]
      let overlap = Math.min(stop_frac, h.stop_frac) - Math.max(start_frac, h.start_frac)
      let ratio = overlap > 0 ? overlap/span_len : 0
      addTier(h.idx, (ratio >= 0.25 || overlap >= 10) ? 970000 : 945000)
    }
  }

  addHistHits(index.hist_idx.get(city_fold))
  addHistHits(index.compact_hist_idx.get(city_compact))

  let name_hits = index.name_idx.get(city_fold)
  if (name_hits) {
    for (let i = 0; i < name_hits.length; i++)
      addTier(name_hits[i], 960000)
  }
  let cname_hits = index.compact_name_idx.get(city_compact)
  if (cname_hits) {
    for (let i = 0; i < cname_hits.length; i++)
      addTier(cname_hits[i], 960000)
  }

  let key_hits = index.key_city_idx.get(city_fold)
  if (key_hits) {
    for (let i = 0; i < key_hits.length; i++)
      addTier(key_hits[i], 955000)
  }
  let ckey_hits = index.compact_key_city_idx.get(city_compact)
  if (ckey_hits) {
    for (let i = 0; i < ckey_hits.length; i++)
      addTier(ckey_hits[i], 955000)
  }

  let other_hits = index.other_idx.get(city_fold)
  if (other_hits) {
    for (let i = 0; i < other_hits.length; i++)
      addTier(other_hits[i], 910000)
  }
  let cother_hits = index.compact_other_idx.get(city_compact)
  if (cother_hits) {
    for (let i = 0; i < cother_hits.length; i++)
      addTier(cother_hits[i], 910000)
  }

  for (let k_cand of [city_alias, city_stem]) {
    if (!k_cand)
      continue
    let alias_hits = index.alias_idx.get(k_cand)
    if (alias_hits) {
      for (let i = 0; i < alias_hits.length; i++)
        addTier(alias_hits[i], 820000)
    }
  }

  if (city_stripped_qual && city_stripped_qual !== city_fold) {
    let q_hits = index.name_idx.get(city_stripped_qual)
    if (q_hits) {
      for (let i = 0; i < q_hits.length; i++)
        addTier(q_hits[i], 780000)
    }
    let qo_hits = index.other_idx.get(city_stripped_qual)
    if (qo_hits) {
      for (let i = 0; i < qo_hits.length; i++)
        addTier(qo_hits[i], 770000)
    }
  }

  if (city_phon) {
    let p_hits = index.phonetic_idx.get(city_phon)
    if (p_hits) {
      for (let i = 0; i < p_hits.length; i++)
        addTier(p_hits[i], 720000)
    }
  }

  let evaluateCandidates = function (
    arg0_source: string,
    arg1_max_dist: number,
    arg2_min_tier: number,
    arg3_min_pop: number = 0
  ): CandidateMatch | null {
    let best_local: CandidateMatch | null = null
    for (let [idx, tier] of candidate_tier.entries()) {
      if (tier < arg2_min_tier)
        continue
      let rec = index.records[idx]
      if (arg3_min_pop > 0 && tier < 1050000 && rec.max_pop < arg3_min_pop)
        continue
      let eval_pt = evaluatePointAgainstState(rec.lon, rec.lat, poly_rec, bbox, start_frac, stop_frac)
      let eff_dist = Math.min(eval_pt.active_dist, eval_pt.any_dist)
      if (eff_dist > arg1_max_dist)
        continue

      let score = tier
      if (eval_pt.active_inside)
        score += 450000
      else if (eval_pt.active_dist <= 0.15)
        score += 445000 - Math.round(eval_pt.active_dist*30000)
      else if (eval_pt.active_dist <= 0.50)
        score += 440500 - Math.round((eval_pt.active_dist - 0.15)*100000)
      else if (eval_pt.active_dist <= 2.50)
        score += 405500 - Math.round((eval_pt.active_dist - 0.50)*70000)
      else if (eval_pt.any_inside)
        score += 210000
      else if (eval_pt.any_dist <= 2.50)
        score += 210000 - Math.round(eval_pt.any_dist*50000)
      else
        score += 265500 - Math.round((eff_dist - 2.50)*55000)

      score += Math.round(Math.log10(Math.max(1, rec.max_pop))*24000)

      if (rec.min_year <= stop_frac && rec.max_year >= start_frac)
        score += 25000
      if (rec.is_cap_tier)
        score += 10000
      if (!rec.is_agglomeration && !rec.is_ghsl)
        score += 10000
      else if (!rec.is_agglomeration)
        score += 5000

      let rec_country_low = rec.country.toLowerCase().trim()
      if (rec_country_low.length >= 3 && state_name_low && state_name_low.includes(rec_country_low))
        score += 15000

      if (rec.max_pop < 1000 && arch_re.test(`${rec.key} ${rec.name}`))
        score -= 150000

      if (!best_local || score > best_local.score)
        best_local = { match_tier: tier, rec, score, source: arg0_source }
    }
    return best_local
  }

  let best = evaluateCandidates('PRIMARY', 2.5, 720000, 0)
  if (best)
    return best

  best = evaluateCandidates('STAGE_2_CURATED', 5.5, 1050000, 0)
  if (best)
    return best

  //Pass B: In-polygon strict fuzzy & exact-word prefix match (dist <= 0.35°)
  if (city_fold) {
    let near_ids = getRecordsNearState(poly_rec, bbox, 0.35, index.spatial_grid, index.records, start_frac, stop_frac)
    let city_words = city_fold.split(' ')
    let first_ch = city_fold[0]
    let first_tok = city_words[0]
    let is_single_word_query = city_words.length === 1
    let max_ed = city_fold.length >= 9 ? 2 : (city_fold.length >= 5 ? 1 : 0)
    let phon_first = phoneticFold(first_tok)[0] || ''

    for (let i = 0; i < near_ids.length; i++) {
      let idx = near_ids[i]
      let rec = index.records[idx]
      let eval_pt = evaluatePointAgainstState(rec.lon, rec.lat, poly_rec, bbox, start_frac, stop_frac)
      let eff_dist = Math.min(eval_pt.active_dist, eval_pt.any_dist)
      if (eff_dist > 0.35)
        continue
      let base_k = rec.key.replace(/(?:_\d+|\s*\(\d+\))+$/, '').replace(/\[.*?\]/g, '').trim()
      let key_pref = base_k.lastIndexOf('-') > 0 ? base_k.slice(0, base_k.lastIndexOf('-')) : base_k
      let names_pool = [rec.name, key_pref, ...rec.other_names, ...rec.hist_spans.map((arg0_h) => arg0_h.name)]

      for (let x = 0; x < names_pool.length; x++) {
        let fn = foldName(names_pool[x])
        if (!fn)
          continue
        if (first_tok.length >= 6 && (fn === first_tok || fn.startsWith(first_tok + ' '))) {
          addTier(idx, 310000)
          break
        }
        if (max_ed > 0) {
          let fn_phon_first = phoneticFold(fn)[0] || ''
          if (fn[0] !== first_ch && (!phon_first || fn_phon_first !== phon_first))
            continue
          if (!is_single_word_query) {
            let fn_words = fn.split(' ')
            if (fn_words.length < 2 || fn_words[1].slice(0, 3) !== city_words[1].slice(0, 3))
              continue
          }
          if (editDistanceBounded(city_fold, fn, max_ed) <= max_ed) {
            addTier(idx, 300000)
            break
          }
        }
      }
    }

    best = evaluateCandidates('PASS_B', 0.35, 300000, 0)
    if (best)
      return best
  }

  //Pass C: Micro-polity active-era centroid snap (only when active-era single polygon footprint <= 1.25°)
  if (poly_rec && poly_rec.frames.length > 0) {
    let active_frames: PolyKeyframe[] = []
    for (let i = 0; i < poly_rec.frames.length; i++) {
      let fr = poly_rec.frames[i]
      if (fr.year_frac <= stop_frac + 5 && fr.end_frac >= start_frac - 5)
        active_frames.push(fr)
    }
    let frames_to_use = active_frames.length > 0 ? active_frames : poly_rec.frames
    let a_max_lat = -Infinity
    let a_max_lon = -Infinity
    let a_min_lat = Infinity
    let a_min_lon = Infinity
    let sum_lat = 0
    let sum_lon = 0
    let vc = 0

    for (let i = 0; i < frames_to_use.length; i++) {
      let rings = frames_to_use[i].rings
      for (let x = 0; x < rings.length; x++) {
        let rb = rings[x].bbox
        if (rb[0] < a_min_lon)
          a_min_lon = rb[0]
        if (rb[2] > a_max_lon)
          a_max_lon = rb[2]
        if (rb[1] < a_min_lat)
          a_min_lat = rb[1]
        if (rb[3] > a_max_lat)
          a_max_lat = rb[3]
        for (let y = 0; y < rings[x].outer.length; y++) {
          sum_lon += rings[x].outer[y][0]
          sum_lat += rings[x].outer[y][1]
          vc++
        }
      }
    }

    let active_span = vc > 0 ? Math.max(a_max_lon - a_min_lon, a_max_lat - a_min_lat) : Infinity
    if (active_span <= 1.25 && vc > 0) {
      let c_lat = sum_lat/vc
      let c_lon = sum_lon/vc
      let near_ids = getRecordsInBBox([c_lon, c_lat, c_lon, c_lat], 0.65, index.spatial_grid, index.records)
      let best_micro: CandidateMatch | null = null

      for (let i = 0; i < near_ids.length; i++) {
        let rec = index.records[near_ids[i]]
        let eval_pt = evaluatePointAgainstState(rec.lon, rec.lat, poly_rec, bbox, start_frac, stop_frac)
        let eff_dist = Math.min(eval_pt.active_dist, eval_pt.any_dist)
        if (eff_dist > 0.65)
          continue
        let d = Math.hypot(rec.lon - c_lon, rec.lat - c_lat)
        if (d > 0.65)
          continue
        let score = 200000
        if (rec.min_year <= stop_frac)
          score += 20000
        if (rec.is_cap_tier)
          score += 5000
        score += Math.min(8000, Math.round(Math.log10(Math.max(1, rec.max_pop))*1200))
        score += Math.round(5000/(1 + d*10))
        if (rec.max_pop < 1000 && arch_re.test(`${rec.key} ${rec.name}`))
          score -= 150000
        if (!best_micro || score > best_micro.score)
          best_micro = { match_tier: 200000, rec, score, source: 'PASS_C' }
      }
      if (best_micro)
        return best_micro
    }
  } else if (!poly_rec && bbox && bbox.length >= 4) {
    let span = Math.max(Math.abs(bbox[2] - bbox[0]), Math.abs(bbox[3] - bbox[1]))
    if (span <= 1.25) {
      let c_lon = (bbox[0] + bbox[2])*0.5
      let c_lat = (bbox[1] + bbox[3])*0.5
      let near_ids = getRecordsInBBox(bbox, 0.65, index.spatial_grid, index.records)
      let best_micro: CandidateMatch | null = null
      for (let i = 0; i < near_ids.length; i++) {
        let rec = index.records[near_ids[i]]
        let d = Math.hypot(rec.lon - c_lon, rec.lat - c_lat)
        if (d > 0.65)
          continue
        let score = 200000 + Math.min(8000, Math.round(Math.log10(Math.max(1, rec.max_pop))*1200)) + Math.round(5000/(1 + d*10))
        if (rec.max_pop < 1000 && arch_re.test(`${rec.key} ${rec.name}`))
          score -= 150000
        if (!best_micro || score > best_micro.score)
          best_micro = { match_tier: 200000, rec, score, source: 'PASS_C' }
      }
      if (best_micro)
        return best_micro
    }
  }

  best = evaluateCandidates('STAGE_2', 5.5, 945000, 25000)
  if (best)
    return best

  //Return statement
  return null
}

/**
 * Runs Stadestér 2.0 key alignment across all 12 capital chunk files using `.naissance` polygons.
 *
 * @returns {void}
 */
function main (): void {
  //Declare local instance variables
  let chunk_dir = path.resolve('tests/capitals/chunks')
  let chunk_files = fs.readdirSync(chunk_dir).filter((arg0_f) => /^chunk_\d+\.txt$/i.test(arg0_f)).sort()
  let dry_run = process.argv.includes('--dry-run')
  let hdr_pat = /^STATE:\s*\[(\d+)\]\s*(.*?)\s*\([^)]+\)\s*\[fill:\s*(#[0-9A-Fa-f]+)\]\s*$/
  let index = buildSettlementIndex()
  let needed_ids = new Set<number>()
  let outside_poly: string[] = []
  let pass_b_hits: string[] = []
  let pass_c_hits: string[] = []
  let poly_index: Map<number, StatePolygonRecord>
  let raw_states = JSON.parse(fs.readFileSync(path.resolve('data/atlas/temp/states.json'), 'utf-8'))
  let states_by_id = new Map<number, StateRecord>()
  let tl_pat = /^(\s*)(-?\d+\.\d+\.\d+)\s*->\s*(-?\d+\.\d+\.\d+):\s*(.+?)(?:\s+\[(.+)\])?\s*$/
  let total_changed = 0
  let total_entries = 0
  let unmatched: string[] = []

  //Function body
  for (let i = 0; i < raw_states.length; i++) {
    let s = raw_states[i]
    if (s && s.state_id !== undefined)
      states_by_id.set(Number(s.state_id), s)
  }

  for (let i = 0; i < chunk_files.length; i++) {
    let lines = fs.readFileSync(path.join(chunk_dir, chunk_files[i]), 'utf-8').split(/\r?\n/)
    for (let x = 0; x < lines.length; x++) {
      let hm = hdr_pat.exec(lines[x])
      if (hm)
        needed_ids.add(Number(hm[1]))
    }
  }

  poly_index = buildStatePolygonIndex(needed_ids)
  console.log(`[align_capital_chunks] Indexed ${index.records.length} settlements, ${states_by_id.size} states, ${poly_index.size} polygon entities (dry_run=${dry_run}).`)

  for (let f_i = 0; f_i < chunk_files.length; f_i++) {
    let file_name = chunk_files[f_i]
    let file_path = path.join(chunk_dir, file_name)
    let raw = fs.readFileSync(file_path, 'utf-8')
    let eol = raw.includes('\r\n') ? '\r\n' : '\n'
    let lines = raw.split(/\r?\n/)
    let cur_sid = 0
    let cur_status = 'CAPITAL'
    let file_changed = 0

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i]
      let hm = hdr_pat.exec(line)
      if (hm) {
        cur_sid = Number(hm[1])
        cur_status = 'CAPITAL'
        continue
      }
      if (line.startsWith('---')) {
        cur_sid = 0
        continue
      }
      if (line.trim().startsWith('STATUS:')) {
        cur_status = line.trim().slice('STATUS:'.length).trim() === 'ACAPITAL' ? 'ACAPITAL' : 'CAPITAL'
        continue
      }
      if (cur_status !== 'CAPITAL' || !cur_sid)
        continue

      let tm = tl_pat.exec(line)
      if (!tm)
        continue

      total_entries++
      let indent = tm[1]
      let start_s = tm[2]
      let stop_s = tm[3]
      let city = tm[4].trim()
      let old_key = (tm[5] || '').trim()
      let start_frac = parseYearMonthDay(start_s).year_frac
      let stop_frac = parseYearMonthDay(stop_s).year_frac
      let poly_rec = poly_index.get(cur_sid)
      let state = states_by_id.get(cur_sid)

      let match = selectBestKey(cur_sid, state, poly_rec, city, start_frac, stop_frac, index)
      if (!match || match.score <= 0) {
        unmatched.push(`${file_name} [${cur_sid}] ${state?.name || ''}: "${city}" (old=${old_key})`)
        continue
      }

      let eval_pt = evaluatePointAgainstState(match.rec.lon, match.rec.lat, poly_rec, state?.bbox, start_frac, stop_frac)
      let eff_dist = Math.min(eval_pt.active_dist, eval_pt.any_dist)
      if (!eval_pt.active_inside && eff_dist > 1.5)
        outside_poly.push(`[${cur_sid}] ${state?.name || ''} (${start_s}->${stop_s}): "${city}" -> [${match.rec.key}] (${match.rec.lon.toFixed(2)},${match.rec.lat.toFixed(2)}) dist=${eff_dist.toFixed(2)}°`)
      if (match.source === 'PASS_B')
        pass_b_hits.push(`[${cur_sid}] ${state?.name || ''}: "${city}" -> [${match.rec.key}] (name="${match.rec.name}", dist=${eff_dist.toFixed(2)}°)`)
      if (match.source === 'PASS_C')
        pass_c_hits.push(`[${cur_sid}] ${state?.name || ''}: "${city}" -> [${match.rec.key}] (name="${match.rec.name}", pop=${match.rec.max_pop}, old=${old_key})`)

      let new_line = `${indent}${start_s} -> ${stop_s}: ${city} [${match.rec.key}]`
      if (new_line !== line) {
        lines[i] = new_line
        file_changed++
        total_changed++
      }
    }

    if (!dry_run && file_changed > 0)
      fs.writeFileSync(file_path, lines.join(eol), 'utf-8')

    console.log(`[align_capital_chunks] ${file_name}: ${file_changed} entries updated.`)
  }

  console.log(`\nSummary: total_entries=${total_entries}, total_changed=${total_changed}, unmatched=${unmatched.length}, pass_b=${pass_b_hits.length}, pass_c=${pass_c_hits.length}, outside_polygon(>1.5deg)=${outside_poly.length}`)
  if (unmatched.length > 0) {
    console.log('\n--- UNMATCHED ---')
    for (let i = 0; i < unmatched.length; i++)
      console.log(unmatched[i])
  }
  if (pass_b_hits.length > 0) {
    console.log('\n--- PASS B MATCHES ---')
    for (let i = 0; i < pass_b_hits.length; i++)
      console.log(pass_b_hits[i])
  }
  if (pass_c_hits.length > 0) {
    console.log('\n--- PASS C MATCHES ---')
    for (let i = 0; i < pass_c_hits.length; i++)
      console.log(pass_c_hits[i])
  }
  if (outside_poly.length > 0) {
    console.log('\n--- OUTSIDE POLYGON (>1.5deg) ---')
    for (let i = 0; i < outside_poly.length; i++)
      console.log(outside_poly[i])
  }
}

main()
