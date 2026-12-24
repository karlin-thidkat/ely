package app.karlin.orders;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/** עטיפה לאתר ההזמנות: פותחת אך ורק את כתובת האתר. כל כתובת אחרת חסומה. */
public class MainActivity extends Activity {
  static final String HOST = "orders.karlin-ofot.workers.dev";
  static final String HOME = "https://" + HOST + "/";
  static final int FILE = 1;
  WebView web;
  ValueCallback<Uri[]> chooser;

  /** דפדפן בתוך אפליקציה לא יודע להוריד קבצים שנוצרו בדף ולא להדפיס – מעבירים אותם לאפליקציה. */
  static final String HOOK = "(function(){if(window.__app)return;window.__app=1;"
      + "var send=function(a){var n=a.download||'file';fetch(a.href).then(function(r){return r.blob()}).then(function(b){var f=new FileReader();"
      + "f.onload=function(){AndroidApp.save(n,b.type||'application/octet-stream',String(f.result).split(',')[1]||'')};f.readAsDataURL(b)}).catch(function(){AndroidApp.failed()})};"
      + "var is=function(a){return a&&a.hasAttribute&&a.hasAttribute('download')&&/^(blob|data):/.test(a.href)};"
      + "var c=HTMLElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(is(this))send(this);else c.call(this)};"
      + "document.addEventListener('click',function(e){var t=e.target.closest?e.target:null;if(!t)return;var a=t.closest('a[download]');"
      + "if(is(a)){e.preventDefault();send(a);return}"
      + "if(t.closest('#pv-print')){e.preventDefault();e.stopPropagation();var p=document.getElementById('pv-pdf');if(p)p.click()}},true)})()";

  /** חזרה: סוגר תצוגה מקדימה או חלון, אחר כך המסך הקודם. ממסך הבית – יציאה. */
  static final String BACK = "(function(){var x=document.getElementById('pv-close');if(x){x.click();return 'stay'}"
      + "var m=document.getElementById('modal'),s=history.state,open=document.getElementById('wk')||(m&&!m.classList.contains('hidden'));"
      + "if(!s||!s.v)return 'exit';if(open){history.back();return 'stay'}"
      + "if(s.v==='admin'&&(!s.p||!s.p.tab||s.p.tab==='dashboard'))return 'exit';history.back();return 'stay'})()";

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    web = new WebView(this);
    web.setBackgroundColor(0xFFF8F3EC);
    setContentView(web);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setSupportMultipleWindows(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setTextZoom(100);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    web.addJavascriptInterface(new Bridge(), "AndroidApp");
    web.setWebViewClient(new Client());
    web.setWebChromeClient(new Chrome());
    if (state == null || web.restoreState(state) == null) web.loadUrl(HOME);
  }

  @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
  @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }

  @Override public void onBackPressed() {
    web.evaluateJavascript(BACK, r -> { if (r == null || !r.contains("stay")) moveTaskToBack(true); });
  }

  static boolean isSite(Uri u) { return "https".equals(u.getScheme()) && HOST.equalsIgnoreCase(u.getHost()) && (u.getPort() == -1 || u.getPort() == 443); }

  void toast(String t) { Toast.makeText(this, t, Toast.LENGTH_LONG).show(); }

  void whatsapp(Uri u) {
    for (String p : new String[] { "com.whatsapp", "com.whatsapp.w4b" }) {
      try { startActivity(new Intent(Intent.ACTION_VIEW, u).setPackage(p)); return; } catch (ActivityNotFoundException e) { /* הבא */ }
    }
    toast("וואטסאפ לא מותקן בטלפון הזה");
  }

  class Client extends WebViewClient {
    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest q) {
      Uri u = q.getUrl();
      String scheme = String.valueOf(u.getScheme());
      if (isSite(u)) return false;
      if (!q.isForMainFrame()) return !"about".equals(scheme);
      if (scheme.equals("tel") || scheme.equals("mailto")) {
        try { startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_SENDTO, u)); } catch (ActivityNotFoundException e) { toast("אין בטלפון אפליקציה מתאימה"); }
      } else if (scheme.equals("https") && "wa.me".equalsIgnoreCase(u.getHost())) whatsapp(u);
      else toast("הקישור הזה לא נפתח מתוך האפליקציה");
      return true;
    }

    /** גם תמונות, גופנים וקריאות רקע: רק מהאתר עצמו ומהגופנים שלו. */
    @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest q) {
      Uri u = q.getUrl();
      String scheme = String.valueOf(u.getScheme()), host = String.valueOf(u.getHost());
      if (isSite(u) || scheme.equals("data") || scheme.equals("blob") || scheme.equals("about")) return null;
      if (scheme.equals("https") && (host.equals("fonts.googleapis.com") || host.equals("fonts.gstatic.com"))) return null;
      return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null, new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onPageStarted(WebView v, String url, Bitmap icon) { v.evaluateJavascript(HOOK, null); }
    @Override public void onPageFinished(WebView v, String url) { v.evaluateJavascript(HOOK, null); }

    @Override public void onReceivedError(WebView v, WebResourceRequest q, WebResourceError e) {
      if (q.isForMainFrame()) problem(v, "אין חיבור לאינטרנט", "בדקו את החיבור ונסו שוב.");
    }

    /** תעודה לא מוכרת: אף פעם לא ממשיכים, רק מסבירים. */
    @Override public void onReceivedSslError(WebView v, SslErrorHandler h, SslError e) {
      h.cancel();
      if (isSite(Uri.parse(e.getUrl()))) problem(v, "החיבור לאתר לא מאובטח", "ייתכן שתעודת הסינון לא מותקנת בטלפון. פנו לחברת הסינון.");
    }

    void problem(WebView v, String title, String text) {
      v.loadDataWithBaseURL(HOME, "<html lang=he dir=rtl><meta name=viewport content='width=device-width'><body style='font:18px sans-serif;background:#f8f3ec;color:#3b1d0d;text-align:center;padding:35vh 24px 0'>"
          + "<b>" + title + "</b><p>" + text + "</p><a href='" + HOME + "' style='display:inline-block;background:#55290f;color:#fff;padding:14px 32px;border-radius:12px;text-decoration:none'>ניסיון נוסף</a>", "text/html", "utf-8", HOME);
    }
  }

  class Chrome extends WebChromeClient {
    @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
      if (chooser != null) chooser.onReceiveValue(null);
      chooser = cb;
      // לא מסננים לפי סוג: מנהלי קבצים רבים לא מכירים xlsx. האתר בודק את הקובץ בעצמו
      Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
      try { startActivityForResult(i, FILE); } catch (ActivityNotFoundException e) { chooser = null; toast("אין בטלפון אפליקציה לבחירת קבצים"); return false; }
      return true;
    }
  }

  @Override protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    if (code != FILE || chooser == null) return;
    Uri u = result == RESULT_OK && data != null ? data.getData() : null;
    chooser.onReceiveValue(u == null ? null : new Uri[] { u });
    chooser = null;
  }

  class Bridge {
    @JavascriptInterface public void failed() { runOnUiThread(() -> toast("הקובץ לא נשמר. נסו שוב.")); }

    @JavascriptInterface public void save(String name, String mime, String b64) {
      String type = mime.split(";")[0], file = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", " ").trim();
      if (file.isEmpty()) file = "file";
      final String shown = file;
      if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
        runOnUiThread(() -> { requestPermissions(new String[] { android.Manifest.permission.WRITE_EXTERNAL_STORAGE }, 2); toast("אשרו שמירת קבצים ולחצו שוב על ההורדה"); });
        return;
      }
      try {
        byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
        if (Build.VERSION.SDK_INT < 29) {
          File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
          dir.mkdirs();
          File f = new File(dir, file);
          int dot = file.lastIndexOf('.');
          for (int i = 1; f.exists(); i++) f = new File(dir, (dot > 0 ? file.substring(0, dot) : file) + " (" + i + ")" + (dot > 0 ? file.substring(dot) : ""));
          try (OutputStream o = new FileOutputStream(f)) { o.write(bytes); }
          runOnUiThread(() -> toast("נשמר בתיקיית ההורדות: " + shown));
          return;
        }
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, file);
        v.put(MediaStore.MediaColumns.MIME_TYPE, type);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        try (OutputStream o = getContentResolver().openOutputStream(u)) { o.write(bytes); }
        runOnUiThread(() -> { if (!isFinishing()) saved(u, type, shown); });
      } catch (Exception e) { failed(); }
    }
  }

  void saved(Uri u, String type, String name) {
    new AlertDialog.Builder(this).setTitle("הקובץ נשמר").setMessage(name + "\nבתיקיית ההורדות של הטלפון")
        .setPositiveButton("פתיחה", (d, w) -> open(new Intent(Intent.ACTION_VIEW).setDataAndType(u, type)))
        .setNeutralButton("שיתוף", (d, w) -> open(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), name)))
        .setNegativeButton("סגירה", null).show();
  }

  void open(Intent i) {
    try { startActivity(i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (ActivityNotFoundException e) { toast("אין בטלפון אפליקציה שפותחת את הקובץ הזה"); }
  }
}
