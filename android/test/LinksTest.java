package app.karlin.orders;

import java.net.URI;

/** javac -d OUT java/app/karlin/orders/Links.java test/LinksTest.java && java -cp OUT app.karlin.orders.LinksTest */
public class LinksTest {
  static int n, bad;
  static void is(String what, boolean want, boolean got) { n++; if (want != got) { bad++; System.out.println("BAD " + what); } }
  static void url(String u, boolean site, boolean page, boolean file) {
    URI x = URI.create(u);
    is("site " + u, site, Links.site(x.getScheme(), x.getHost(), x.getPort()));
    is("page " + u, page, Links.payPage(x.getScheme(), x.getHost(), x.getPort(), x.getPath()));
    is("file " + u, file, Links.payFile(x.getScheme(), x.getHost(), x.getPort(), x.getPath()));
  }
  public static void main(String[] a) {
    url("https://orders.karlin-ofot.workers.dev/?page=sale", true, false, false);
    url("http://orders.karlin-ofot.workers.dev/", false, false, false);
    url("https://orders.karlin-ofot.workers.dev.example.com/", false, false, false);
    url("https://orders.karlin-ofot.workers.dev:8443/", false, false, false);
    url("https://nedar.im/TEST1?Amount=10", false, true, true);
    url("https://NEDAR.im/TEST1", false, true, true);
    url("http://nedar.im/TEST1", false, false, false);
    url("https://www.matara.pro/nedarimplus/online/?mosad=1", false, true, true);
    url("https://www.matara.pro/NedarimPlus/Accessibility.js", false, true, true);
    url("https://matara.pro/", false, false, false);
    url("https://www.matara.pro.example.com/nedarimplus/", false, false, false);
    url("https://x@example.com/nedarimplus/", false, false, false);
    url("https://www.google.com/recaptcha/api.js", false, false, true);
    url("https://www.google.com/search?q=1", false, false, false);
    url("https://fonts.gstatic.com/a.woff2", false, false, true);
    url("https://example.com/", false, false, false);
    is("bit", true, Links.bit("https", "www.bitpay.co.il"));
    is("bit fake", false, Links.bit("https", "xbitpay.co.il"));
    is("bit http", false, Links.bit("http", "www.bitpay.co.il"));
    System.out.println(n + " checks, " + bad + " bad");
    if (bad > 0) System.exit(1);
  }
}
