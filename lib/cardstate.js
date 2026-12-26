// Kortets status i Inköparen (docs/ANALYSKO.md). Exakt en gäller åt gången. Ren logik.
//   vantar      Väntar på bildanalys
//   pagar       Bildanalys pågår
//   dygnstak    Dygnstak uppnått: tas upp igen nästa dygn (UTC)
//   inga        Inga hästar eller ryttare identifierade
//   otillrackligt  why = pris_saknas | prisgrund_oklar | bild_saknas | bild_olasbar | analysen_misslyckades
//   granska     Kräver manuell granskning: kalkylen finns men antalet är osäkert
//   klar        Färdig värdering
//   pausad      Automatisk värdering är pausad och annonsen har ingen sparad värdering
//   vilande     Köad före eller under en paus: analyseras inte automatiskt
//
// rest = pausad | vilande när annonsens jobb ligger stilla. text, image = köns status för texten och bilden. capped = taket är nått för respektive kö.
export function cardState({ text, image = null, image_active = false, vision = true, capped = {}, estimate = null, level = null, corrected = false, rest = null }) {
  if (!estimate) return ["vantar", "pagar"].includes(text) ? { state: rest ?? (capped.text ? "dygnstak" : "vantar") } : { state: "otillrackligt", why: "analysen_misslyckades" };
  // Har du själv angett antalen spelar bilden ingen roll.
  if (!corrected && vision && ["vantar", "pagar"].includes(image)) return { state: rest ?? (image === "pagar" && image_active ? "pagar" : capped.image ? "dygnstak" : "vantar") };
  if (estimate.status === "klar") return { state: level === "lag" ? "granska" : "klar" };
  if (estimate.status !== "antal_saknas") return { state: "otillrackligt", why: estimate.status };
  if (corrected || image === "klar") return { state: "inga" };
  return { state: "otillrackligt", why: image && !["vantar", "pagar"].includes(image) ? "bild_olasbar" : "bild_saknas" };
}
