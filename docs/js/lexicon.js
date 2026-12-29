/* Words visitors use for the same thing. The archive says "טלפון נייד" and "הרחקה מן האולם" where people type "סלולארי" and "הוצאת בעל דין".
   The list is short and written by hand; every word it adds is shown to the visitor under the answer, and one checkbox turns it off.
   Words are listed without a prefix: the engine adds ה/ב/ל/ש... by itself. */
export const SYNONYMS = [
  {words: "סלולארי סלולרי סלולאר סלולר נייד ניידים פלאפון פלאפונים סמארטפון"},
  // "only": the ordinary endings of פרש give other words (פרשה, פרשת, פרשנות), so exactly these forms are searched
  {only: true, words: "פרש פרשה פרשו פורש פורשים פרישה פרישת פרישתו פרישתה פרישתם גמלאות", keys: "פרש פרשו פורש פורשת פרישה פרישת פרישתו פרישתה גמלאות גמלאי גמלאית", skip: "מפורש ומפורש המפורש במפורש שמפורש מפורשים ומפורשים המפורשים מפורשת פרשה הפרשה בפרשה לפרשה ופרשה מפרשה שהפרשה והפרשה מהפרשה לפרש ולפרש מפרש שמפרש המפרש ומפרש הפרש בהפרש להפרש ההפרש"},
  {words: "התפטר התפטרה התפטרו התפטרות התפטרותו התפטרותה להתפטר"},
  {words: "הרחקה הרחקת הרחקתו הרחקתה הרחקתם להרחיק להרחיקו הורחק הרחיק הרחיקה סילוקו"},
  {words: "סחבת עיכוב עיכובים התמשכות שיהוי השתהות התארכות"},
  {words: "צעק צעקה צעקות צרח צרחה צרחות"},
  {words: "סניגור סנגור סניגורית סנגורית סניגורים סנגורים"},
  {words: "רשמקול הקלטה הקלטת הקלטות"},
];
/* A turn of phrase and the words the documents use for it.
   "see": documents a person read and found to speak to exactly this matter. They open the list, marked as chosen by hand; no answer is written.
   "quote": the sentence in each of them that speaks to it, copied from the document as it is. */
export const PHRASES = [
  {when: /(הוצא(ה|ת|ת[וה]|תם)|(ל|י|ת|)הוציא(ו|ה|ם|)|סילוק|(גירש|לגרש|העיף|העיפ[הו]|זרק|זרק[הו])) .*(בעלי? ה?דין|ה?צד|ה?צדדים|מתלונ[ןת]|עורכ?ת? ה?דין|עו"ד|אול|דיון)/, add: ["הרחקה", "אולם"]},
  {when: /(שופט|דיין|קאדי|רשם)[א-ת]* (ש?(כבר )?(אינו|אינה|לא|אינם) (מכהנ?[א-ת]*|עוד)|לשעבר|בדימוס|ש?סיי?מ?ם?[א-ת]* .*(תפקיד|כהונ))/, add: ["פרש", "מכהן"]},
  {when: /(סמכות|מוסמכ|לברר|לבדוק|לטפל|להתלונן|תלונ).*(שופט|דיין|דיינ|קאדי|רשמ?ת?|רשם)[א-ת]*( [א-ת]+)? (ש|ה|ש?כבר |אחרי ש|לאחר ש)?(פרש|פרשה|פרשו|פורש|פרישתו|פרישתה|פרישה|גמלאי|גמלאית|לגמלאות|בגמלאות|בדימוס|לשעבר)(?![א-ת])/, add: ["מכהן"],
   see: ["book-ב", "rep-2022-057", "221-24-000"],
   quote: /אינה עוסקת בתלונות.*שופט שפרש|בדימוס, אשר כיום.*בסמכות הנציב|שפרשו אינם מכהנים/},
];
