// Lead capture — the main pipeline: uploads media to Firebase Storage,
// then sends one JSON POST to the newLead endpoint. Submit is always
// intercepted (preventDefault); a parallel fire-and-forget copy also
// goes to Formspree via fetch (fields only, no file upload).
(function () {
  "use strict";

  var API =
    "https://europe-west1-my-nimni.cloudfunctions.net/newLead?key=nimni2026lead";
  var BIZ_PHONE = "0542-426-661";
  // הוואטסאפ העסקי - אותו מספר של כפתורי הוואטסאפ באתר
  var BIZ_WA = "972542426661";
  var MAX_FILE = 300 * 1024 * 1024; // עד 300MB - כמו טופס הסקר

  // מקור ההגעה (29.11.2026): מאיפה הגולש הגיע לאתר - מודעה, חיפוש,
  // אתר אחר או כניסה ישירה. נקבע לפי הסדר: תוויות utm בכתובת, מזהי
  // קליק שהפלטפורמות מוסיפות לבד (גוגל, צ'אט ג'יפיטי, מטא), מנוע
  // חיפוש, אתר מפנה, ובסוף כניסה ישירה. נשמר ב-cookie ל-30 יום:
  // המקור האחרון גובר, וכניסה ישירה לא דורסת מקור קודם. נשלח עם
  // הטופס אל newLead. כל כשל כאן נבלע - הטופס והוואטסאפ ממשיכים
  // לעבוד בדיוק כמו קודם.
  var SRC_COOKIE = "nimni_utm";
  var SRC_DAYS = 30;
  var UTM_KEYS = ["source", "medium", "campaign", "content", "term"];
  // מזהי הקליק והפרמטרים שנשמרים גולמיים, כפי שהגיעו
  var CLICK_KEYS = ["gclid", "gbraid", "wbraid", "gad_source",
    "gad_campaignid", "fbclid", "oppref", "olref", "utm_id"];

  function cut(v, max) {
    return String(v == null ? "" : v).slice(0, max);
  }

  // הפרמטרים שבכתובת: שמות באותיות קטנות, והמופע הראשון של כל שם
  // (תווית שמופיעה פעמיים בכתובת נקראת פעם אחת)
  function queryParams(search) {
    var out = {};
    var parts = String(search || "").replace(/^\?/, "").split("&");
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf("=");
      if (eq < 1) continue;
      var k;
      var v;
      try {
        k = decodeURIComponent(parts[i].slice(0, eq).replace(/\+/g, " "));
        v = decodeURIComponent(parts[i].slice(eq + 1).replace(/\+/g, " "));
      } catch (err) {
        continue;
      }
      k = k.toLowerCase();
      v = v.replace(/^\s+|\s+$/g, "");
      if (v && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
    }
    return out;
  }

  // שם המארח של כתובת, בלי www. כניסה מאפליקציית אנדרואיד
  // (android-app://com.openai.chatgpt/) מחזירה את שם החבילה
  function hostOf(url) {
    var m = /^[a-z][a-z0-9+.\-]*:\/\/([^\/?#:@]+)/i.exec(String(url || ""));
    return m ? m[1].toLowerCase().replace(/^www\./, "") : "";
  }

  function ownHost() {
    return String(window.location.hostname || "")
      .toLowerCase().replace(/^www\./, "");
  }

  function searchEngine(host) {
    if (/^(m\.)?google\.[a-z.]{2,6}$/.test(host) ||
        host === "com.google.android.googlequicksearchbox") {
      return "google";
    }
    if (/(^|\.)bing\.com$/.test(host)) return "bing";
    if (/(^|\.)yahoo\.[a-z.]{2,6}$/.test(host)) return "yahoo";
    if (/(^|\.)duckduckgo\.com$/.test(host)) return "duckduckgo";
    return "";
  }

  function isChatGpt(host) {
    return host === "chatgpt.com" || host === "chat.openai.com" ||
      host === "com.openai.chatgpt";
  }

  // המקור של הכניסה הנוכחית. null = אין סימן חדש (ניווט בתוך האתר
  // או כניסה ישירה), והמקור השמור נשאר בתוקף
  function arrivalNow() {
    var q = queryParams(window.location.search);
    var t = {};
    var i;
    var hasUtm = false;
    for (i = 0; i < UTM_KEYS.length; i++) {
      var val = q["utm_" + UTM_KEYS[i]];
      if (val) {
        t[UTM_KEYS[i]] = cut(val, 150);
        hasUtm = true;
      }
    }
    var click = {};
    var hasClick = false;
    for (i = 0; i < CLICK_KEYS.length; i++) {
      if (q[CLICK_KEYS[i]]) {
        click[CLICK_KEYS[i]] = cut(q[CLICK_KEYS[i]], 200);
        hasClick = true;
      }
    }
    // מזהה קליק מעיד על הפלטפורמה גם כשאין תוויות
    var byClick = null;
    if (click.gclid || click.gbraid || click.wbraid || click.gad_source ||
        click.gad_campaignid) {
      byClick = ["google", "cpc"];
    } else if (click.oppref || click.olref) {
      byClick = ["chatgpt", "cpc"];
    } else if (click.fbclid) {
      byClick = ["meta", ""];
    }
    var ref = String(document.referrer || "");
    var host = hostOf(ref);
    var external = !!host && host !== ownHost();

    if (hasUtm || byClick) {
      // 1. תוויות בכתובת, כמו שהן. 2. מה שחסר בהן משלים מזהה הקליק
      if (!t.source && byClick) {
        t.source = byClick[0];
        if (!t.medium && byClick[1]) t.medium = byClick[1];
      }
      if (!t.source && external) {
        t.source = searchEngine(host) ||
          (isChatGpt(host) ? "chatgpt.com" : cut(host, 150));
      }
    } else if (external) {
      var engine = searchEngine(host);
      if (engine) {
        // 3. מנוע חיפוש
        t.source = engine;
        t.medium = "organic";
      } else if (isChatGpt(host)) {
        // 4. אתר מפנה. צ'אט ג'יפיטי (גם מהאפליקציה) מסומן אורגני
        t.source = "chatgpt.com";
        t.medium = "referral";
        t.campaign = "gpt_organic";
      } else {
        t.source = cut(host, 150);
        t.medium = "referral";
      }
    } else {
      return null;
    }
    t.at = new Date().toISOString();
    if (hasClick) t.click = click;
    t.landing = cut(window.location.pathname || "/", 200);
    if (external) t.referrer = cut(ref, 300);
    return t;
  }

  function readArrival() {
    try {
      var m = new RegExp("(?:^|;\\s*)" + SRC_COOKIE + "=([^;]*)")
        .exec(document.cookie || "");
      if (!m) return null;
      var o = JSON.parse(decodeURIComponent(m[1]));
      return o && typeof o === "object" ? o : null;
    } catch (err) {
      return null;
    }
  }

  function writeArrival(t) {
    try {
      var val = encodeURIComponent(JSON.stringify(t));
      // cookie מוגבל ל-4KB: ערך ארוך מדי נשמר בלי הערכים הגולמיים
      if (val.length > 3000) {
        var slim = { at: t.at };
        for (var i = 0; i < UTM_KEYS.length; i++) {
          if (t[UTM_KEYS[i]]) slim[UTM_KEYS[i]] = t[UTM_KEYS[i]];
        }
        val = encodeURIComponent(JSON.stringify(slim));
      }
      var exp = new Date(Date.now() + SRC_DAYS * 864e5).toUTCString();
      document.cookie = SRC_COOKIE + "=" + val + "; expires=" + exp +
        "; path=/; SameSite=Lax" +
        (window.location.protocol === "https:" ? "; Secure" : "");
    } catch (err) {
      /* בלי cookie המקור תקף לדף הנוכחי בלבד */
    }
  }

  // המקור התקף לדף הזה: סימן חדש מהכניסה הנוכחית, ואם אין - השמור
  var arrival = null;
  try {
    arrival = arrivalNow();
    if (arrival) {
      writeArrival(arrival);
    } else {
      arrival = readArrival();
      if (!arrival) {
        // 5. כניסה ישירה - רק כשאין מקור שמור
        arrival = {
          source: "direct",
          medium: "direct",
          at: new Date().toISOString(),
          landing: cut(window.location.pathname || "/", 200),
        };
        writeArrival(arrival);
      }
    }
  } catch (err) {
    arrival = null;
  }

  // מה שנשלח עם הטופס: התוויות (utm) והערכים הגולמיים של הכניסה (touch)
  function addArrival(payload) {
    try {
      if (!arrival) return;
      var utm = {};
      var n = 0;
      for (var i = 0; i < UTM_KEYS.length; i++) {
        if (arrival[UTM_KEYS[i]]) {
          utm[UTM_KEYS[i]] = arrival[UTM_KEYS[i]];
          n++;
        }
      }
      if (n) payload.utm = utm;
      var raw = {};
      if (arrival.click) raw.click = arrival.click;
      if (arrival.landing) raw.landing = arrival.landing;
      if (arrival.referrer) raw.referrer = arrival.referrer;
      if (arrival.at) raw.at = arrival.at;
      payload.touch = raw;
    } catch (err) {
      /* הטופס נשלח גם בלי מקור */
    }
  }

  // חתימה נסתרת (26.09.2026): כל הודעת וואטסאפ שהאתר מכין מקבלת
  // בסופה תווים ברוחב אפס שהלקוח לא רואה - חתימה קבועה ואחריה
  // 4 תווים שמקודדים את הדף (0 = U+200B, 1 = U+200C). השרת מזהה
  // לפיהם שהפנייה הגיעה מהאתר ומאיזה דף, בלי שום טקסט גלוי.
  var MARK_SIG = "⁠‍⁠";
  var PAGE_CODES = {
    index: 0, about: 1, services: 2, contact: 3,
    "apartment-transfer-page": 4, "office-transfer-page": 5,
    "crane-transfer-page": 6, "single-item-page": 7, "storage-page": 8,
    "packing-page": 9, gallery: 10,
  };
  function siteMark() {
    var code = PAGE_CODES[pageId()];
    if (typeof code !== "number") code = 15;
    var bits = "";
    for (var b = 3; b >= 0; b--) {
      bits += (code >> b) & 1 ? "‌" : "​";
    }
    return MARK_SIG + bits + "⁠";
  }

  // מספר הלחיצה (02.12.2026): מי שלוחץ על כפתור וואטסאפ לא עובר דרך
  // הטופס, ולכן המקור שלו נשלח לשרת בנפרד, ברגע הלחיצה, תחת מספר
  // אקראי. אותו מספר נכנס לחתימה הנסתרת - 40 תווים אחרי תווי הדף
  // (0 = U+200B, 1 = U+200C) ותו סוגר - וכשההודעה מגיעה השרת מחבר
  // ביניהם. הטקסט שהלקוח רואה לא משתנה, וכל כשל כאן נבלע: הוואטסאפ
  // נפתח בדיוק כמו קודם.
  var CLICK_API =
    "https://europe-west1-my-nimni.cloudfunctions.net/webClick?key=nimni2026lead";
  var clickToken = "";
  try {
    var HEX = "0123456789abcdef";
    var rnd = null;
    if (window.crypto && window.crypto.getRandomValues) {
      rnd = new Uint8Array(10);
      window.crypto.getRandomValues(rnd);
    }
    for (var ti = 0; ti < 10; ti++) {
      clickToken += HEX.charAt(
        rnd ? rnd[ti] & 15 : Math.floor(Math.random() * 16));
    }
  } catch (err) {
    clickToken = "";
  }
  function tokenMark() {
    if (!/^[0-9a-f]{10}$/.test(clickToken)) return "";
    var bits = "";
    for (var i = 0; i < clickToken.length; i++) {
      var n = parseInt(clickToken.charAt(i), 16);
      for (var b = 3; b >= 0; b--) {
        bits += (n >> b) & 1 ? "‌" : "​";
      }
    }
    return bits + "⁠";
  }

  // הפתק לשרת: מספר הלחיצה, הדף והמקור. sendBeacon נשלח גם כשהדף
  // מתחלף או נסגר מיד אחרי הלחיצה
  function registerClick() {
    try {
      if (!arrival || !tokenMark()) return;
      var note = { token: clickToken, pageId: pageId() };
      addArrival(note);
      var body = JSON.stringify(note);
      if (typeof navigator !== "undefined" && navigator.sendBeacon &&
          navigator.sendBeacon(CLICK_API, body)) {
        return;
      }
      fetch(CLICK_API, {
        method: "POST",
        body: body,
        keepalive: true,
        mode: "no-cors",
      }).catch(function () {});
    } catch (err) {
      /* הוואטסאפ נפתח גם בלי הפתק */
    }
  }

  // כל לחיצה על קישור וואטסאפ בדף (גם לחיצה אמצעית ותפריט "פתח
  // בכרטיסייה חדשה"), כולל כפתור "המשך בוואטסאפ" שנוצר אחרי הטופס
  function isWhatsappLink(el) {
    for (var n = el, hops = 0; n && hops < 8; n = n.parentNode, hops++) {
      if (n.tagName === "A") {
        var href = (n.getAttribute && n.getAttribute("href")) || "";
        return href.indexOf("wa.me/") !== -1 ||
          href.indexOf("api.whatsapp.com/send") !== -1;
      }
    }
    return false;
  }
  function onLinkPress(e) {
    try {
      if (isWhatsappLink(e.target)) registerClick();
    } catch (err) {
      /* לא חוסם את הקישור */
    }
  }
  try {
    document.addEventListener("click", onLinkPress, true);
    document.addEventListener("auxclick", onLinkPress, true);
    document.addEventListener("contextmenu", onLinkPress, true);
  } catch (err) {
    /* בלי האזנה אין פתק, והחתימה הרגילה ממשיכה לעבוד */
  }

  // המשך בוואטסאפ (26.09.2026): אחרי שהטופס נקלט, הלקוח עובר
  // לוואטסאפ של נימני עם ההודעה כבר כתובה. ברגע שהוא לוחץ "שלח"
  // שם, המערכת מקבלת את הוואטסאפ שלו ויכולה לענות לו אוטומטית -
  // מטופס לבד אי אפשר לפתוח שיחת וואטסאפ.
  function whatsappUrl(payload) {
    var lines = ["שלום, אשמח להצעת מחיר:"];
    if (payload.name) lines.push("שם: " + payload.name);
    if (payload.phone) lines.push("טלפון: " + payload.phone);
    if (payload.message) lines.push(payload.message);
    if (payload.itemsList) lines.push("רשימת פריטים: " + payload.itemsList);
    return (
      "https://wa.me/" + BIZ_WA + "?text=" +
      encodeURIComponent(lines.join("\n") + siteMark() + tokenMark()));
  }

  // כפתור "המשך בוואטסאפ" ליד הודעת התודה - למקרה שהמעבר האוטומטי
  // נחסם או שהלקוח חזר לדף
  function showWhatsappButton(form, url) {
    var old = form.querySelector(".wa-continue");
    if (old) old.remove();
    var a = document.createElement("a");
    a.className = "btn btn-custom wa-continue";
    a.href = url;
    a.target = "_blank";
    a.rel = "noreferrer";
    a.style.marginTop = "10px";
    a.style.display = "inline-block";
    a.textContent = "המשך בוואטסאפ";
    form.appendChild(a);
  }

  // כפתורי הוואטסאפ של האתר (כפתור צף, כותרת, פוטר): הטקסט שהלקוח
  // רואה נשאר בדיוק כמו שהוא, ורק החתימה הנסתרת מתווספת בסופו, כדי
  // שהמערכת תדע שהלקוח הגיע מהאתר גם כשלא מילא טופס.
  var DEFAULT_WA_TEXT = "היי😀 אשמח לברר לגבי הובלה";
  function markWhatsappLinks() {
    var links = document.querySelectorAll(
      'a[href*="api.whatsapp.com/send"], a[href*="wa.me/"]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute("href") || "";
      var m = /[?&]text=([^&#]*)/.exec(href);
      var text = "";
      if (m) {
        try {
          text = decodeURIComponent(m[1].replace(/\+/g, " "));
        } catch (err) {
          text = "";
        }
      }
      if (text.indexOf(MARK_SIG) !== -1) continue;
      var marked = (text || DEFAULT_WA_TEXT) + siteMark() + tokenMark();
      var base = href.replace(/[?&]text=[^&#]*/, "");
      if (base.indexOf("?") === -1) base = base.replace("&", "?");
      var sep = base.indexOf("?") === -1 ? "?" : "&";
      links[i].setAttribute(
        "href", base + sep + "text=" + encodeURIComponent(marked));
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", markWhatsappLinks);
  } else {
    markWhatsappLinks();
  }

  var storage = null;
  if (typeof firebase !== "undefined") {
    firebase.initializeApp({
      apiKey: "AIzaSyAgPCps_tJ5tUtCD5GPfDknCpsISym2HoA",
      projectId: "my-nimni",
      appId: "1:728066755188:web:f3800f0883f57779791f21",
      storageBucket: "my-nimni.firebasestorage.app",
    });
    if (firebase.storage) storage = firebase.storage();
  }

  function fieldValue(form, name) {
    var el = form.elements[name];
    return el && el.value ? el.value.trim() : "";
  }

  function pageId() {
    var p = window.location.pathname.split("/").pop() || "index.html";
    return p.replace(/\.html?$/i, "") || "index";
  }

  function setStatus(form, text) {
    var el = form.querySelector("#successSender");
    if (!el) {
      el = document.createElement("span");
      form.appendChild(el);
    }
    el.textContent = text;
  }

  // אותה קונבנציה כמו העלאת הסקר: leads/{timestamp}_{filename}
  function uploadFile(f) {
    var name =
      "leads/" +
      Date.now() +
      "_" +
      (f.name || "video").replace(/[^\w.\-]/g, "_");
    return storage
      .ref()
      .child(name)
      .put(f)
      .then(function (snap) {
        return snap.ref.getDownloadURL();
      });
  }

  // שליחה מקבילה ל-Formspree, fire-and-forget: כשל או איטיות כאן
  // לא משפיעים על מסלול newLead, על העלאת המדיה או על הודעת ההצלחה.
  // קבצים מצורפים לא נשלחים - רק שם הקובץ כטקסט בשדה file.
  function sendToFormspree(form, fileName) {
    try {
      var fd = new FormData(form);
      fd.delete("file");
      if (fileName) fd.set("file", fileName);
      fetch("https://formspree.io/f/xzblzkye", {
        method: "POST",
        headers: { Accept: "application/json" },
        body: fd,
        keepalive: true,
      }).catch(function () {});
    } catch (err) {
      /* מבודד במכוון */
    }
  }

  function send(payload) {
    return fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
    });
  }

  document.querySelectorAll("form.form-ui").forEach(function (form) {
    if (form.dataset.leadCapture) return;
    form.dataset.leadCapture = "1";

    form.addEventListener("submit", function (e) {
      e.preventDefault(); // תמידי - Formspree נשלח ב-fetch מקביל, לא ב-submit רגיל
      var btn = form.querySelector(
        'input[type="submit"], button[type="submit"]');
      if (btn) btn.disabled = true;

      var payload = {
        name: fieldValue(form, "name"),
        phone: fieldValue(form, "phone"),
        email: fieldValue(form, "email"),
        message: fieldValue(form, "message"),
        itemsList: fieldValue(form, "itemsList"),
        source: "website1",
        pageId: pageId(),
      };
      // מקור ההגעה: מאיזה ערוץ, קמפיין ומודעה הגולש הגיע
      addArrival(payload);

      var filesEl = form.elements["file"];
      var files =
        filesEl && filesEl.files
          ? Array.prototype.slice.call(filesEl.files)
          : [];
      files = files.filter(function (f) {
        if (f.size > MAX_FILE) {
          alert("קובץ גדול מדי (עד 300MB): " + f.name);
          return false;
        }
        return true;
      });

      // מסלול מקביל ל-Formspree - לא ממתינים לו ולא תלויים בו
      sendToFormspree(
        form,
        files
          .map(function (f) {
            return f.name;
          })
          .join(", "));

      var uploads = Promise.resolve([]);
      if (files.length && storage) {
        setStatus(form, "מעלה סרטון... נא להמתין");
        uploads = Promise.all(files.map(uploadFile));
      }

      var waUrl = whatsappUrl(payload);
      var done = function () {
        if (btn) btn.disabled = false;
        form.reset();
        setStatus(form,
          "תודה! הפרטים התקבלו — ממשיכים בוואטסאפ, לחצו שם על שלח.");
        showWhatsappButton(form, waUrl);
        // הפתק של מספר הלחיצה - למקרה שהוואטסאפ של הלקוח הוא מספר
        // אחר מזה שבטופס, ונולד ממנו ליד נפרד
        registerClick();
        // מעבר אוטומטי לוואטסאפ עם ההודעה המוכנה: בסלולר נפתחת
        // האפליקציה, במחשב וואטסאפ ווב
        setTimeout(function () {
          window.location.href = waUrl;
        }, 600);
      };
      var failed = function () {
        if (btn) btn.disabled = false;
        setStatus(
          form,
          "השליחה נכשלה. אפשר להתקשר אלינו: " + BIZ_PHONE);
      };

      uploads
        .then(function (urls) {
          if (urls && urls.length) payload.mediaUrls = urls;
          return send(payload);
        })
        .then(done, function () {
          // ההעלאה או השליחה נכשלו - ניסיון שני בלי המדיה
          delete payload.mediaUrls;
          send(payload).then(done, failed);
        });
    });
  });
})();
