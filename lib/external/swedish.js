// Annonsrubriker på finska, polska och danska/norska → svenska, så att kortet går att bedöma
// utan att öppna annonsen. En egen ordlista: inga nätanrop, ingen kostnad och ingen AI.
// Bara för visning. Bedömningen (assess.js) har egna ord och påverkas aldrig härifrån.
// Ord som saknas i listan lämnas som de är, och originalet visas alltid bredvid.
import { clean } from "./contract.js";

// Rad: "svenska: ord ord". Finska och polska hittas även utan accenter.
// _ eller - mellan = flera ord i följd. ~ först = tvetydigt ord ("ja", "i", "to"): översätts,
// men avgör inte ensamt vilket språk rubriken är på.
const FI = `
häst: hevonen hevosen hevosta heppa
hästar: hevoset hevosia hevosten hepat
ponny: poni ponin ponia
ponnyer: ponit poneja ponien
föl: varsa varsan varsat varsoja
sto: tamma tamman
ston: tammat tammoja
hingst: ori oriin
valack: ruuna
arabhäst: arabianhevonen
arabiskt: arabi
fjordhäst: vuonohevonen
islandshäst: islanninhevonen
shetlandsponny: shetlanninponi
arbetshäst: työhevonen
enhörning: yksisarvinen
enhörningar: yksisarviset yksisarvisia
ryttare: ratsastaja ratsastajan ratsastajaa ratsastajat ratsastajia
flicka: tyttö
flickor: tytöt tyttöjä
pojke: poika
kvinna: nainen
man: mies
gubbe: ukkeli ukko
människor: ihmiset ihmisiä
bonde: maanviljelijä
veterinär: eläinlääkäri
älva: keiju
älvor: keijut keijuja
figur: figuuri hahmo figuurin
figurer: figuurit figuureja figuuria hahmot hahmoja
leksak: lelu
leksaker: lelut leluja
djur: eläin eläimet eläimiä
vilda djur: villieläimet villieläimiä
set: setti setin
paket: paketti pakkaus
samling: kokoelma
parti: erä
sadel: satula satulan
sadlar: satulat satuloita
träns: suitset
grimma: riimu
täcke: loimi
täcken: loimet loimia
borstar: harjat harjoja
borstpaket: harjapakki
sadelställ: satulateline
napp: tutti
nappflaska: tuttipullo
hjälm: kypärä
hjälmar: kypärät
matskål: ruokakuppi
ben: luu
med ben: luulla
tillbehör: tarvikkeet tarvikkeita varusteet varusteita lisävarusteet lisävarusteita
saker: tavaraa tavarat tavaroita
stall: talli tallin
staket: aita aidat aitaa
hinder: este esteet esteitä
vagn: vaunu vaunut kärry kärryt
bil: auto
traktor: traktori
hö: heinä heinää
hund: koira koiran
hundar: koirat koiria
valp: pentu
valpar: pennut pentuja
katt: kissa kissan
katter: kissat kissoja
kattunge: kissanpentu
ko: lehmä
kor: lehmät lehmiä
kalv: vasikka
tjur: sonni
oxe: härkä
gris: sika
grisar: siat sikoja
får: lammas lampaat lampaita
bagge: pässi
lamm: karitsa
get: vuohi
getter: vuohet vuohia
höna: kana
hönor: kanat kanoja
tupp: kukko
anka: ankka
gås: hanhi
åsna: aasi
kanin: kani pupu
kaniner: kanit pupuja puput
lejon: leijona leijonan leijonat leijonia
tiger: tiikeri
leopard: leopardi
gepard: gepardi
geparder: gepardit gepardeja
elefant: elefantti norsu
elefanter: elefantit norsut
giraff: kirahvi
zebra: seepra
noshörning: sarvikuono
flodhäst: virtahepo
krokodil: krokotiili
apa: apina
apor: apinat apinoita
kamel: kameli
lama: laama
buffel: puhveli
bison: biisoni piisoni
afrikansk: afrikan
antilop: antilooppi
spjutantilop: keihäsantiloopi keihäsantilooppi
myrslok: muurahaiskarhu
myrpiggsvin: muurahaiskäpy
komodovaran: komodonvaraani
björn: karhu
björnar: karhut karhuja
isbjörn: jääkarhu
isbjörnar: jääkarhut
varg: susi
vargar: sudet susia
räv: kettu
rävar: ketut kettuja
lodjur: ilves
älg: hirvi
älgar: hirvet hirviä
ren: poro
renar: porot poroja
rådjur: peura
vildsvin: villisika
ekorre: orava
igelkott: siili
uggla: pöllö
örn: kotka
delfin: delfiini
val: valas
haj: hai
säl: hylje
sköldpadda: kilpikonna
orm: käärme
drake: lohikäärme
drakar: lohikäärmeet
dinosaurie: dinosaurus
dinosaurier: dinosaurukset dinosauruksia
familj: perhe
unge: poikanen
ungar: poikaset poikasia
liten: pieni
små: pienet pieniä
stor: iso suuri
stora: isot isoja suuret
ny: uusi
nya: uudet
begagnad: käytetty
vit: valkoinen
svart: musta
brun: ruskea
grå: harmaa
röd: punainen
rosa: pinkki
blå: sininen
grön: vihreä
två: kaksi
tre: kolme
fyra: neljä
fem: viisi
sex: kuusi
st: kpl
~och: ja
~mamma: emo
~eller: tai
~med: kanssa
~olika: eri
`;
const PL = `
häst: koń konia koniem konik konika
hästar: konie koni końmi koniki koników
ponny: kuc kuca kucyk kucyka
ponnyer: kuce kucyki kucyków
föl: źrebak źrebaka źrebaki źrebaków źrebię źrebięta
sto: klacz klaczy
hingst: ogier ogiera
kallblod: zimnokrwisty
ras: rasy
polsk: polski
fjord: fiordzki fiord
shetland: szetlandzki
lipizzaner: lipicański lipicańskie
percheron: perszeron
stegrande: stający_dęba
enhörning: jednorożec
enhörningar: jednorożce
ryttare: jeździec jeźdźca jeźdźcem jeźdźcy
flicka: dziewczynka
pojke: chłopiec
bonde: rolnik rolnika
älva: elfka wróżka wróżki
figur: figurka figurkę
figurer: figurki figurek
leksak: zabawka
leksaker: zabawki
för barn: dla_dzieci
för djur: dla_zwierząt
för häst: dla_konia
för kaniner: dla_królików
djur: zwierzę zwierzęta zwierząt zwierzątka
set: zestaw zestawie zestawy
samling: kolekcja
sadel: siodło siodła
träns: uzda uzdy ogłowie
täcke: derka
rutig: kratka kratkę
tillbehör: akcesoria akcesoriami dodatki dodatkami
utsmyckning: ozdobami ozdoby
man: grzywa grzywę grzywą grzywie
svans: ogon
fläta: warkoczem warkocz
blommor: kwiatami kwiaty
förband: opatrunkiem
klubba: maczugą
stall: stajnia stajni
box: boks
lada: stodoła
inhägnad: zagroda
hage: wybieg
staket: ogrodzenie płot
hinder: przeszkoda przeszkody
djurklinik: lecznica
mobil: mobilna
hö: siano
balar: snopek snopki
bil: samochód auto
släp: przyczepa
hund: pies psa
hundar: psy psów
valp: szczeniak szczeniaka szczeniaczek szczeniaki szczenię sczczenię
liten hund: piesek
dalmatinvalp: dalmatyńczyka
dalmatiner: dalmatyńczyki dalmatyńczyk
katt: kot kota
katter: koty kotów
kattunge: kotek kociak
ko: krowa krowy
kalv: cielak cielę
tjur: byk
gris: świnia
grisar: świnie
smågris: prosiak prosię świnka
marsvin: świnek_morskich świnka_morska
får: owca owce
lamm: jagnię baranek
get: koza kozy
höna: kura
hönor: kury
tupp: kogut
anka: kaczka kaczki
gås: gęś
åsna: osioł osiołek osiołka
kanin: królik królika
kaniner: króliki królików
lejon: lew lwa lwy
lejoninna: lwica
tiger: tygrys tygrysa
gepard: geparda
elefant: słoń słonia
elefanter: słonie
giraff: żyrafa żyrafy
flodhäst: hipopotam
noshörning: nosorożec
krokodil: krokodyl
apa: małpa
gorilla: goryl
kamel: wielbłąd
björn: niedźwiedź niedźwiedzia
björnar: niedźwiedzie
isbjörn: niedźwiedź_polarny
varg: wilk wilka
vargar: wilki
räv: lis lisek
lodjur: ryś
älg: łoś
rådjur: sarna sarny
hjort: jeleń
hjortar: jelenie
vildsvin: dzik dziki
ekorre: wiewiórka
igelkott: jeż
uggla: sowa sowy
örn: orzeł
pingvin: pingwin
haj: rekin
säl: foka
val: wieloryb
späckhuggare: orka
orm: wąż
sköldpadda: żółw
drake: smok smoka
drakar: smoki
dinosaurie: dinozaur
dinosaurier: dinozaury dinozaurów
familj: rodzina
bevingat: skrzydlaty
vingar: skrzydła
rörliga: ruchome
ung: młody młoda młode młodego
vuxen: dorosły dorosła
liten: mały mała małe małego
stor: duży duża duże wielka wielki
ny: nowy nowa
nya: nowe
med lapp: z_metką
i gott skick: stan_dobry
original: oryginał
märkt: sygnowana
unik: unikat
år: roku rok
utgåva: edycja
alla hjärtans dag: walentynki
beskrivning: opis
rekommenderas: polecam
höjd: wysokość
längd: długość
låter: wydaje_dźwięki
morötter: marchewki
ögon: oczami
blå: niebieskie niebieskimi niebieski
vit: biały biała
vita: białe białą
svart: czarny czarna czarnego
svarta: czarne
svartvit: czarno-biały
brun: brązowy brązowa brązowego gniady gniada
mörkbrun: ciemnobrązowy
beige: beżowy beżowa
rosa: różowa różowy
grå: siwy szary
lång: długą długa
prickar: kropki
två: dwa dwie
tre: trzy trzech
fyra: cztery czterech
fem: pięć pięciu
sex: sześć sześciu
st: szt sztuk sztuki
~och: i oraz
~med: z ze
~utan: bez
~för: dla
~på: na
~i: w
~från: od
`;
const DA = `
häst: hest hesten
hästar: heste hester hestene
föl: føl føllet
sto: hoppe
ponnyer: ponyer
enhörning: enhjørning
enhörningar: enhjørninger
ryttare: rytter rytteren ryttere
människor: mennesker
människa: menneske
djur: dyr dyrene
djurfigurer: dyrefigurer
bondgård: bondegård bondegårdsdyr
paket: pakke pakken
sadel: saddel
grisar: grise griser
katter: katte
hundar: hunde
kor: køer
björn: bjørn
björnar: bjørne bjørner
isbjörn: isbjørn
varg: ulv
vargar: ulve ulver
räv: ræv
älg: elg
rådjur: rådyr
fåglar: fugle
uggla: ugle
drake: drage
drakar: drager
smurfar: smølfer
smurf: smølf
berg: bjerg
isberg: isbjerg
stall: stald
staket: hegn
leksaker: legetøj leketøy
tillbehör: tilbehør
oanvänd: ubrugt
använd: brugt
säljes: sælges
begagnad: brukt
blandade: blandede
olika: forskellige
~stora: store
vit: hvid hvit
st: stk
och: og
~två: to
~annan: anden
~annat: andet
~några: nogle
~från: fra
~inte: ikke
~ny: ny
`;

const plain = (s) => s.toLowerCase();
const fold = (s) => plain(s).replace(/ł/g, "l").normalize("NFD").replace(/\p{M}/gu, "");

function build(name, list, key) {
  const words = new Map();
  const weak = new Set();
  for (const line of list.trim().split("\n")) {
    const [left, right] = line.split(": ");
    for (const w of right.split(" ")) {
      const k = key(w).replace(/[_-]/g, " ");
      words.set(k, left.replace("~", ""));
      if (left.startsWith("~")) weak.add(k);
    }
  }
  return { name, key, words, weak };
}
// Danskan ligger så nära svenskan att accenterna behövs ("føl" är danska, "föl" svenska).
const LANGS = [build("finska", FI, fold), build("polska", PL, fold), build("danska", DA, plain)];

// → { title, lang } eller null när rubriken redan är på svenska eller inget ord känns igen.
export function inSwedish(title) {
  const text = clean(title);
  const parts = text.split(/(\p{L}+)/u); // udda platser är ord
  const hits = (l) => parts.filter((w, i) => i % 2 && l.words.has(l.key(w)) && !l.weak.has(l.key(w))).length;
  const [best] = LANGS.map((l) => ({ l, n: hits(l) })).sort((a, b) => b.n - a.n);
  if (!best.n) return null;
  const { l } = best;
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    const pair = i % 2 && parts[i + 2] && /^[ -]$/.test(parts[i + 1]) ? l.words.get(`${l.key(w)} ${l.key(parts[i + 2])}`) : null;
    if (pair) i += 2;
    out += pair ?? (i % 2 ? (l.words.get(l.key(w)) ?? w) : w);
  }
  out = out.charAt(0).toUpperCase() + out.slice(1);
  return plain(out) === plain(text) ? null : { title: out, lang: l.name };
}
