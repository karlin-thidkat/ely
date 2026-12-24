package app.karlin.orders;

import java.util.Locale;

/** אילו כתובות מותר לפתוח. כל השאר חסום. בלי תלות באנדרואיד, כדי שאפשר יהיה לבדוק ב-Java רגילה (LinksTest). */
final class Links {
  static final String SITE = "orders.karlin-ofot.workers.dev";

  private static String low(String s) { return s == null ? "" : s.toLowerCase(Locale.ROOT); }
  private static boolean secure(String scheme, int port) { return "https".equals(low(scheme)) && (port == -1 || port == 443); }

  static boolean site(String scheme, String host, int port) { return secure(scheme, port) && SITE.equals(low(host)); }

  /** דף שמותר לעבור אליו במסך התשלום: הקישור הקצר של נדרים ודפי נדרים פלוס בלבד. */
  static boolean payPage(String scheme, String host, int port, String path) {
    String h = low(host);
    if (!secure(scheme, port)) return false;
    return h.equals("nedar.im") || (h.equals("www.matara.pro") || h.equals("matara.pro")) && low(path).startsWith("/nedarimplus/");
  }

  static boolean font(String scheme, String host) { return "https".equals(low(scheme)) && (low(host).equals("fonts.googleapis.com") || low(host).equals("fonts.gstatic.com")); }

  /** «אני לא רובוט», כשנדרים מבקשים אותו. */
  static boolean captcha(String scheme, String host, int port, String path) {
    String h = low(host);
    return secure(scheme, port) && (h.equals("www.google.com") || h.equals("www.gstatic.com") || h.equals("www.recaptcha.net")) && low(path).startsWith("/recaptcha/");
  }

  /** קבצים שדף התשלום טוען לעצמו. */
  static boolean payFile(String scheme, String host, int port, String path) {
    return payPage(scheme, host, port, path) || font(scheme, host) || captcha(scheme, host, port, path);
  }

  static boolean bit(String scheme, String host) { String h = low(host); return "https".equals(low(scheme)) && (h.equals("bitpay.co.il") || h.endsWith(".bitpay.co.il")); }
}
