/**
 * Spoken Urdu and Hindi sound alike, so AI models often write Urdu in Hindi letters (Devanagari).
 * This turns such text into Urdu script, so the user never sees Hindi. Other text is untouched.
 */
const DEVANAGARI = /[ऀ-ॿ]/;
export const hasHindi = (t: string) => DEVANAGARI.test(t);

/** Words whose Urdu spelling can't be worked out from sound, and Hindi words Urdu speakers don't use. */
const WORDS: Record<string, string> = Object.fromEntries(
  `है ہے|हैं ہیں|हूँ ہوں|हूं ہوں|हो ہو|था تھا|थी تھی|थे تھے|नहीं نہیں|नही نہیں|न نہ|ना نہ|में میں|मैं میں|मैंने میں نے|यह یہ|ये یہ|वह وہ|वो وہ|वे وہ|और اور|एक ایک|कि کہ|क्या کیا|किया کیا|क्यों کیوں|कैसे کیسے|कैसा کیسا|कैसी کیسی|कौन کون|कौनसा کون سا|लिए لیے|लिये لیے|दिया دیا|गया گیا|गई گئی|गए گئے|इस اس|उस اس|इसे اسے|उसे اسے|इन ان|उन ان|अब اب|सब سب|पर پر|से سے|को کو|का کا|की کی|के کے|ने نے|तो تو|भी بھی|ही ہی|जी جی|मुझे مجھے|मुझसे مجھ سے|मुझको مجھ کو|मेरा میرا|मेरी میری|मेरे میرے|आपका آپ کا|आपकी آپ کی|आपके آپ کے|आपको آپ کو|कुछ کچھ|बहुत بہت|अच्छा اچھا|अच्छी اچھی|अच्छे اچھے|शुक्रिया شکریہ|धन्यवाद شکریہ|कृपया براہ کرم|नमस्ते السلام علیکم|नमस्कार السلام علیکم|सलाम سلام|अस्सलाम السلام|अस्सलामु السلام|अलैकुम علیکم|वालेकुम وعلیکم|वालैकुम وعلیکم|वअलैकुम وعلیکم|सहायता مدد|मदद مدد|समय وقت|वक्त وقت|वक़्त وقت|ज़रूर ضرور|जरूर ضرور|ज़रूरत ضرورت|जरूरत ضرورت|खुश خوش|ख़ुश خوش|खुशी خوشی|ख़ुशी خوشی|खबर خبر|ख़बर خبر|सवाल سوال|प्रश्न سوال|जवाब جواب|उत्तर جواب|मालूम معلوم|पता پتا|सही صحیح|साहब صاحب|साहिब صاحب|सुबह صبح|तारीख تاریخ|तारीख़ تاریخ|दफ्तर دفتر|दफ़्तर دفتر|इंतज़ार انتظار|इंतजार انتظار|माफ़ معاف|माफ معاف|माफ़ी معافی|माफी معافی|मौसम موسم|इंशाअल्लाह ان شاء اللہ|अल्लाह اللہ|ख़ुदा خدا|खुदा خدا|हाफ़िज़ حافظ|हाफिज حافظ|राजधानी دارالحکومت|दारुलहुकूमत دارالحکومت|इस्लामाबाद اسلام آباد|पाकिस्तान پاکستان|कराची کراچی|लाहौर لاہور|उर्दू اردو|उर्दु اردو|हिंदी ہندی|हिन्दी ہندی|शहर شہر|वजह وجہ|कारण وجہ|जगह جگہ|स्थान جگہ|तरह طرح|मतलब مطلب|ख़त्म ختم|खत्म ختم|शुरू شروع|ख़राब خراب|खराब خراب|तबीयत طبیعت|इलाज علاج|औरत عورت|आदमी آدمی|दोस्त دوست|मित्र دوست|ग़लत غلط|गलत غلط|हाल حال|हालत حالت|हाज़िर حاضر|हाजिर حاضر|इजाज़त اجازت|याद یاد|संदेश پیغام|पैगाम پیغام|पैग़ाम پیغام|नाम نام|काम کام|घंटे گھنٹے|मिनट منٹ|सेकंड سیکنڈ|बजे بجے|खोल کھول|खोलो کھولو|खोलें کھولیں|दो دو|कर کر|करो کرو|करें کریں|रहा رہا|रही رہی|रहे رہے|सकता سکتا|सकती سکتی|सकते سکتے|ठीक ٹھیک|हाँ ہاں|हां ہاں|कहाँ کہاں|कहां کہاں|यहाँ یہاں|यहां یہاں|वहाँ وہاں|वहां وہاں|पहले پہلے|बाद بعد|दुनिया دنیا|विश्व دنیا|देश ملک|मुल्क ملک|प्रधानमंत्री وزیراعظم|विंडो ونڈو|नोटपैड نوٹ پیڈ|पत्नी بیوی|पति شوہر|जन्मदिन سالگرہ|जन्म پیدائش|सप्ताह ہفتہ|शनिवार ہفتہ|रविवार اتوار|सोमवार پیر|मंगलवार منگل|बुधवार بدھ|गुरुवार جمعرات|शुक्रवार جمعہ|जानकारी معلومات|छुट्टी چھٹی|छुट्टियाँ چھٹیاں|चाहिए چاہیے|चाहिये چاہیے|वर्तमान موجودہ|सैन्य فوجی|शासन حکومت|सरकार حکومت|अधिक زیادہ|प्रयास کوشش|उपयोग استعمال|प्रयोग استعمال|इस्तेमाल استعمال|इस्तेमाल استعمال|भाषा زبان|क्षमा معذرت|संख्या تعداد|उदाहरण مثال|पुस्तक کتاب|किताब کتاب|विस्तृत تفصیلی|ख़ूबसूरत خوبصورت|खूबसूरत خوبصورت|सुंदर خوبصورت|कृप्या براہ کرم|प्रिय عزیز|परिवार خاندان|जीवन زندگی|स्वागत خوش آمدید|सफल کامیاب|समस्या مسئلہ|मसला مسئلہ|मसला مسئلہ|आवश्यक ضروری|ज़रूरी ضروری|जरूरी ضروری|किसी کسی|किस کس|किससे کس سے|जिस جس|जिन جن|तक تک|साथ ساتھ|बारे بارے|दिन دن|रात رات|शाम شام|दोपहर دوپہر|फिर پھر|लेकिन لیکن|परंतु لیکن|परन्तु لیکن|मगर مگر|या یا|अगर اگر|यदि اگر`
    .split('|')
    .map((p) => [p.slice(0, p.indexOf(' ')).normalize('NFC'), p.slice(p.indexOf(' ') + 1)]),
);

const LETTER: Record<string, string> = {
  क: 'ک', ख: 'کھ', ग: 'گ', घ: 'گھ', ङ: 'ن', च: 'چ', छ: 'چھ', ज: 'ج', झ: 'جھ', ञ: 'ن', ट: 'ٹ', ठ: 'ٹھ', ड: 'ڈ', ढ: 'ڈھ', ण: 'ن',
  त: 'ت', थ: 'تھ', द: 'د', ध: 'دھ', न: 'ن', प: 'پ', फ: 'پھ', ब: 'ب', भ: 'بھ', म: 'م', य: 'ی', र: 'ر', ल: 'ل', ळ: 'ل', व: 'و', श: 'ش', ष: 'ش', स: 'س', ह: 'ہ',
  'ा': 'ا', 'ि': '', 'ी': 'ی', 'ु': '', 'ू': 'و', 'ृ': 'ر', 'ो': 'و', 'ौ': 'و', 'ॉ': 'ا', 'ॅ': '', 'ः': 'ہ', '्': '', 'ऽ': '', 'ॐ': 'اوم',
};
/** A dot below marks the sounds Urdu writes with its own letters. */
const DOTTED: Record<string, string> = { क: 'ق', ख: 'خ', ग: 'غ', ज: 'ز', फ: 'ف', ड: 'ڑ', ढ: 'ڑھ' };
const START: Record<string, string> = { अ: 'ا', आ: 'آ', इ: 'ا', ई: 'ای', उ: 'ا', ऊ: 'او', ऋ: 'ر', ए: 'ای', ऐ: 'ای', ओ: 'او', औ: 'او', ऑ: 'آ', ऍ: 'ای' };
const INSIDE: Record<string, string> = { अ: 'ا', आ: 'ا', इ: 'ئ', ई: 'ئی', उ: 'ؤ', ऊ: 'ؤ', ऋ: 'ر', ए: 'ئی', ऐ: 'ئی', ओ: 'ؤ', औ: 'ؤ', ऑ: 'ا', ऍ: 'ئی' };

function word(w: string): string {
  const known = WORDS[w.normalize('NFC')];
  if (known) return known;
  const c = [...w.normalize('NFD')];
  let out = '';
  for (let i = 0; i < c.length; i++) {
    const last = i === c.length - 1;
    if (c[i + 1] === '़') {
      out += DOTTED[c[i]] ?? LETTER[c[i]] ?? '';
      i++;
    } else if (c[i] in START) {
      out += i === 0 ? START[c[i]] : last && (c[i] === 'ए' || c[i] === 'ऐ') ? 'ئے' : INSIDE[c[i]];
    } else if (c[i] === 'े' || c[i] === 'ै') out += last ? 'ے' : 'ی';
    else if (c[i] === 'ं' || c[i] === 'ँ') out += last ? 'ں' : c[i] === 'ं' && /[पफबभम]/.test(c[i + 1]) ? 'م' : 'ن';
    else if (c[i] === '्' && c[i + 1] === c[i - 1]) i++; // a doubled letter is written once
    else out += LETTER[c[i]] ?? (c[i] === '़' ? '' : c[i]);
  }
  return out;
}

export function toUrduScript(text: string): string {
  if (!hasHindi(text)) return text;
  return text
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[।॥]/g, '۔')
    .replace(/[ऀ-ॣ॰-ॿ]+/g, word)
    .replace(/(?<=[؀-ۿ]),/g, '،')
    .replace(/(?<=[؀-ۿ])\?/g, '؟');
}

/** The one case where Hindi letters are right: the user asked for Hindi. */
export const wantsHindi = (t: string) => /\bhindi\b|ہندی|हिंदी|हिन्दी/i.test(t);

/** Text the assistant is about to write somewhere (typing, files, notes, panels). Names of things to open or click stay as they are. */
export function urduArgs<T>(args: T): T {
  if (!args || typeof args !== 'object') return args;
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => [k, typeof v === 'string' && /^(text|content|value|body|title|message|fact|label|hint|caption)$/.test(k) ? toUrduScript(v) : v]),
  ) as T;
}

/** For text arriving in pieces: holds back an unfinished Hindi word until the rest of it comes. */
export class UrduStream {
  private held = '';
  push(piece: string): string {
    const t = this.held + piece;
    const cut = t.match(/[ऀ-ॣ॰-ॿ]+$/)?.index ?? t.length;
    this.held = t.slice(cut);
    return toUrduScript(t.slice(0, cut));
  }
  flush(): string {
    const t = toUrduScript(this.held);
    this.held = '';
    return t;
  }
}
