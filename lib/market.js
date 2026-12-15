// Modellnumret som text för Sheet och resultatkortet: "13691 (Lens)" eller "13691 (Gemini, obekräftat)".
export const formatArticle = (a) => (a ? `${a.number} (${a.source}${a.verified ? "" : ", obekräftat"})` : "");
