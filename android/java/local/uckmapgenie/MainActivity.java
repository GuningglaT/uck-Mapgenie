package local.uckmapgenie;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A WebView shell. The app itself is the same web code as the desktop one; this class only serves it,
 * gives it files inside the app's private folder, a file picker and downloads without CORS limits.
 */
public class MainActivity extends Activity {
    private static final String HOST = "app.local";
    private WebView web;
    private File data;
    private File temp;
    private final ExecutorService pool = Executors.newFixedThreadPool(6);
    private final Map<String, Uri> picked = new ConcurrentHashMap<String, Uri>();
    private int pickCount = 0;
    private String saveText;
    private int pickRequest;
    private int saveRequest;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        data = new File(getFilesDir(), "data");
        data.mkdirs();
        temp = new File(getCacheDir(), "net");
        delete(temp);
        temp.mkdirs();
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setBackgroundColor(0xff171411);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return HOST.equals(uri.getHost()) ? serve(uri.getPath()) : null;
            }

            // API 24 (not in the SDK jar used to build): no @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (HOST.equals(request.getUrl().getHost())) return false;
                // the bridge is for our own pages only: other links open in the browser
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (Exception ignored) {
                    // no browser installed
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private static String mime(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /** The file for a path inside the private data folder; null when the path tries to leave it. */
    private File inside(File root, String path) {
        try {
            File f = new File(root, path);
            String base = root.getCanonicalPath();
            String full = f.getCanonicalPath();
            return full.equals(base) || full.startsWith(base + File.separator) ? f : null;
        } catch (IOException e) {
            return null;
        }
    }

    private WebResourceResponse serve(String path) {
        try {
            InputStream in;
            if (path.startsWith("/gm/user/")) {
                File f = inside(data, "games/" + path.substring("/gm/user/".length()));
                in = new FileInputStream(f);
            } else if (path.startsWith("/net/")) {
                in = new FileInputStream(inside(temp, path.substring(5)));
            } else if (path.startsWith("/pick/")) {
                in = getContentResolver().openInputStream(picked.get(path.substring(6)));
            } else {
                in = getAssets().open("www" + path);
            }
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-store");
            String type = mime(path);
            return new WebResourceResponse(type, type.startsWith("text") ? "utf-8" : null, 200, "OK", headers, in);
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
        }
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            public void run() {
                web.evaluateJavascript(code, null);
            }
        });
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        out.close();
    }

    private static void delete(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) delete(k);
        f.delete();
    }

    /** Synchronous file access, under /data only. An error comes back as false or null. */
    private class Bridge {
        private File file(String path) {
            if (!path.equals("/data") && !path.startsWith("/data/")) return null;
            return inside(data, path.substring(5));
        }

        /** "d" for a folder, the size for a file, null when there is nothing. */
        @JavascriptInterface
        public String stat(String path) {
            File f = file(path);
            if (f == null || !f.exists()) return null;
            return f.isDirectory() ? "d" : Long.toString(f.length());
        }

        @JavascriptInterface
        public String read(String path) {
            try {
                File f = file(path);
                byte[] all = new byte[(int) f.length()];
                FileInputStream in = new FileInputStream(f);
                int at = 0;
                while (at < all.length) {
                    int n = in.read(all, at, all.length - at);
                    if (n < 0) break;
                    at += n;
                }
                in.close();
                return Base64.encodeToString(all, Base64.NO_WRAP);
            } catch (Exception e) {
                return null;
            }
        }

        @JavascriptInterface
        public boolean write(String path, String base64, boolean append) {
            try {
                FileOutputStream out = new FileOutputStream(file(path), append);
                out.write(Base64.decode(base64, Base64.NO_WRAP));
                out.close();
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean mkdirs(String path) {
            File f = file(path);
            return f != null && (f.isDirectory() || f.mkdirs());
        }

        @JavascriptInterface
        public String list(String path) {
            File f = file(path);
            File[] kids = f == null ? null : f.listFiles();
            if (kids == null) return null;
            JSONArray out = new JSONArray();
            for (File k : kids) out.put((k.isDirectory() ? "d" : "f") + k.getName());
            return out.toString();
        }

        @JavascriptInterface
        public void remove(String path) {
            File f = file(path);
            if (f != null) delete(f);
        }

        @JavascriptInterface
        public boolean rename(String from, String to) {
            File a = file(from);
            File b = file(to);
            return a != null && b != null && a.renameTo(b);
        }

        /** Download in the background; the page is told the HTTP status, then reads /net/<id>. */
        @JavascriptInterface
        public void download(final int id, final String url) {
            pool.execute(new Runnable() {
                public void run() {
                    int status = 0;
                    try {
                        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                        c.setConnectTimeout(20000);
                        c.setReadTimeout(30000);
                        if (!"https".equals(c.getURL().getProtocol())) throw new IOException("https only");
                        status = c.getResponseCode();
                        if (status == 200) copy(c.getInputStream(), new FileOutputStream(new File(temp, Integer.toString(id))));
                    } catch (Exception e) {
                        status = 0;
                    }
                    js("window.__net(" + id + "," + status + ")");
                }
            });
        }

        @JavascriptInterface
        public void release(int id) {
            new File(temp, Integer.toString(id)).delete();
        }

        @JavascriptInterface
        public void pick(int request, String type, boolean multiple) {
            pickRequest = request;
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType(type);
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
            startActivityForResult(i, 1);
        }

        @JavascriptInterface
        public void save(int request, String name, String text) {
            saveRequest = request;
            saveText = text;
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("application/json");
            i.putExtra(Intent.EXTRA_TITLE, name);
            startActivityForResult(i, 2);
        }

        /** Keep the screen on while something is downloading. */
        @JavascriptInterface
        public void busy(final boolean on) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }
    }

    private String nameOf(ContentResolver resolver, Uri uri) {
        Cursor c = resolver.query(uri, null, null, null, null);
        String name = "file";
        if (c != null) {
            int column = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
            if (column >= 0 && c.moveToFirst()) name = c.getString(column);
            c.close();
        }
        return name;
    }

    @Override
    protected void onActivityResult(int request, int result, Intent intent) {
        if (request == 1) {
            JSONArray files = new JSONArray();
            try {
                if (result == RESULT_OK && intent != null) {
                    int many = intent.getClipData() != null ? intent.getClipData().getItemCount() : 1;
                    for (int i = 0; i < many; i++) {
                        Uri uri = intent.getClipData() != null ? intent.getClipData().getItemAt(i).getUri() : intent.getData();
                        String id = Integer.toString(++pickCount);
                        picked.put(id, uri);
                        files.put(new JSONObject().put("id", id).put("name", nameOf(getContentResolver(), uri)));
                    }
                }
            } catch (Exception ignored) {
                // whatever was read so far is returned
            }
            js("window.__picked(" + pickRequest + "," + files.toString() + ")");
        } else if (request == 2) {
            boolean ok = false;
            try {
                if (result == RESULT_OK && intent != null) {
                    OutputStream out = getContentResolver().openOutputStream(intent.getData());
                    out.write(saveText.getBytes("UTF-8"));
                    out.close();
                    ok = true;
                }
            } catch (Exception ignored) {
                ok = false;
            }
            saveText = null;
            js("window.__saved(" + saveRequest + "," + ok + ")");
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.appBack ? window.appBack() : false", new ValueCallback<String>() {
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) moveTaskToBack(true);
            }
        });
    }
}
