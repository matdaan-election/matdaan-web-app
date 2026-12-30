package in.matdaan.client;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintManager;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.util.regex.*;
import org.json.JSONObject;

/** The activity owns the portal window. Only the client origin receives the Android message port. */
public final class PortalActivity extends Activity {
    private static final String HOME = "https://matdaan-electoral-api.onrender.com/";
    private static final Uri ORIGIN = Uri.parse(HOME);
    private static final Pattern INVITE = Pattern.compile(Pattern.quote(HOME) + "#access=([A-Za-z0-9_-]{43})(?=$|\\s|%20|Key:)");
    private static final int SAVE = 20;
    private WebView portal;
    private ProgressBar progress;
    private LinearLayout recovery;
    private WebMessagePort channel;
    private String integration;
    private byte[] pendingFile;
    private static final String ENTRY = HOME + "mobile-shell/index.html";
    private int recoveryAttempts;

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(248,248,241));
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        getWindow().setStatusBarColor(Color.rgb(248,248,241));
        LinearLayout bar = new LinearLayout(this);
        bar.setPadding(dp(16), 0, dp(4), 0);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("Matdaan  /  मतदान");
        title.setTextSize(16);
        title.setTextColor(Color.rgb(31,61,52));
        bar.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        Button menu = new Button(this,null,android.R.attr.borderlessButtonStyle);
        menu.setText("⋮");
        menu.setContentDescription("Matdaan options");
        menu.setOnClickListener(v -> {
            PopupMenu options = new PopupMenu(this,menu);
            options.getMenu().add("Reload portal").setOnMenuItemClickListener(item -> { portal.reload(); return true; });
            options.show();
        });
        bar.addView(menu,dp(48),dp(48));
        root.addView(bar);
        progress = new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
        root.addView(progress,-1,dp(2));
        recovery = new LinearLayout(this);
        recovery.setOrientation(LinearLayout.VERTICAL);
        recovery.setGravity(Gravity.CENTER);
        TextView notice = new TextView(this);
        notice.setText("Matdaan could not connect. Check your connection and retry.");
        notice.setPadding(dp(24),dp(16),dp(24),dp(16));
        recovery.addView(notice);
        Button retry = new Button(this);
        retry.setText("Try again / फिर प्रयास करें");
        retry.setOnClickListener(v -> { recoveryAttempts=0; portal.loadUrl(ENTRY); });
        recovery.addView(retry);
        root.addView(recovery,-1,-1);
        recovery.setVisibility(View.GONE);
        portal = new WebView(this);
        root.addView(portal,new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);
        WebSettings settings = portal.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(portal,false);
        try (InputStream stream = getAssets().open("portal.js");
             BufferedReader reader = new BufferedReader(new InputStreamReader(stream,"UTF-8"))) {
            StringBuilder source = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) source.append(line).append('\n');
            integration = source.toString();
        } catch (IOException missing) { throw new IllegalStateException(missing); }
        portal.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view,int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 ? View.VISIBLE : View.INVISIBLE);
            }
        });
        portal.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request) {
                Uri uri=request.getUrl();
                String path=uri.getPath();
                if (!"https".equals(uri.getScheme()) || !ORIGIN.getAuthority().equals(uri.getAuthority()) ||
                        path==null || !path.startsWith("/mobile-shell/")) return null;
                if (!path.matches("/mobile-shell/[a-zA-Z0-9/_.-]+") || path.contains("..")) return new WebResourceResponse("text/plain","UTF-8",null);
                try {
                    String mime=path.endsWith(".html")?"text/html":path.endsWith(".js")?"application/javascript":
                            path.endsWith(".css")?"text/css":path.endsWith(".woff2")?"font/woff2":"application/manifest+json";
                    java.util.Map<String,String> headers=new java.util.HashMap<>();
                    headers.put("Cache-Control","no-store");
                    headers.put("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-src 'none'; base-uri 'none'");
                    return new WebResourceResponse(mime,path.endsWith(".woff2")?null:"UTF-8",200,"OK",headers,getAssets().open(path.substring(1)));
                } catch(IOException missing){return new WebResourceResponse("text/plain","UTF-8",404,"Missing asset",null,null);}
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (clientPage(uri) && request.isForMainFrame()) return false;
                if (request.isForMainFrame() && "https".equals(uri.getScheme()) && "wa.me".equals(uri.getHost())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW,uri)); }
                    catch (ActivityNotFoundException e) { toast("No app can open WhatsApp links."); }
                }
                return true;
            }
            @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon) {
                closePort();
                portal.setVisibility(View.VISIBLE);
                recovery.setVisibility(View.GONE);
            }
            @Override public void onReceivedError(WebView view,WebResourceRequest request,WebResourceError error) {
                if (request.isForMainFrame()) showRecovery();
            }
            @Override public void onReceivedHttpError(WebView view,WebResourceRequest request,WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) showRecovery();
            }
            @Override public void onPageFinished(WebView view,String url) {
                if (!clientPage(Uri.parse(url)) || recovery.getVisibility()==View.VISIBLE) return;
                view.evaluateJavascript("Boolean(document.getElementById('gate') || document.getElementById('app'))",present -> {
                    if (!"true".equals(present)) showRecovery();
                    else recoveryAttempts=0;
                });
                closePort();
                WebMessagePort[] ports = view.createWebMessageChannel();
                channel = ports[0];
                channel.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                    @Override public void onMessage(WebMessagePort port,WebMessage message) {
                        if (port == channel && clientPage(Uri.parse(view.getUrl()))) handleAction(message.getData());
                    }
                });
                view.evaluateJavascript(integration, ignored -> {
                    if (channel == ports[0]) view.postWebMessage(new WebMessage("matdaan-native",new WebMessagePort[]{ports[1]}),ORIGIN);
                });
            }
        });
        portal.loadUrl(ENTRY);
    }

    private boolean clientPage(Uri uri) {
        return "https".equals(uri.getScheme()) && ORIGIN.getAuthority().equals(uri.getAuthority()) && "/mobile-shell/index.html".equals(uri.getPath());
    }
    private void showRecovery() {
        portal.setVisibility(View.GONE);
        if (recovery.getVisibility()==View.VISIBLE) return;
        recovery.setVisibility(View.VISIBLE);
        if (recoveryAttempts<3) {
            int delay=3000 << recoveryAttempts++;
            recovery.postDelayed(()->{
                if (!isFinishing() && !isDestroyed() && recovery.getVisibility()==View.VISIBLE) portal.loadUrl(ENTRY);
            },delay);
        }
    }
    private void toast(String text) { Toast.makeText(this,text,Toast.LENGTH_LONG).show(); }
    private void handleAction(String raw) {
        if (raw == null || raw.length()>8_000_000) return;
        try {
            JSONObject data = new JSONObject(raw);
            String action = data.getString("action");
            if ("print".equals(action)) {
                PrintManager printer = (PrintManager)getSystemService(Context.PRINT_SERVICE);
                printer.print("Matdaan voter slip",portal.createPrintDocumentAdapter("Matdaan slip"),null);
                return;
            }
            if ("share".equals(action)) {
                String text = data.getString("text");
                if (text.length()<=5000) startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND)
                        .setType("text/plain").putExtra(Intent.EXTRA_TEXT,text),"Share voter slip"));
                return;
            }
            if ("sharePng".equals(action)) {
                File dir=new File(getCacheDir(),"slips");
                dir.mkdirs();
                File[] old=dir.listFiles();
                if(old!=null) for(File f:old) if(f.lastModified()<System.currentTimeMillis()-86400000L) f.delete();
                File file=new File(dir,java.util.UUID.randomUUID()+".png");
                try(FileOutputStream out=new FileOutputStream(file)) {
                    out.write(Base64.decode(data.getString("data"),Base64.DEFAULT));
                }
                Uri uri=new Uri.Builder().scheme("content").authority(getPackageName()+".slips").appendPath(file.getName()).build();
                Intent share=new Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM,uri)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                share.setClipData(android.content.ClipData.newRawUri("Voter slip",uri));
                startActivity(Intent.createChooser(share,"Share slip image"));
                return;
            }
            boolean png = "png".equals(action);
            if ((!png && !"csv".equals(action)) || pendingFile!=null) return;
            pendingFile = Base64.decode(data.getString("data"),Base64.DEFAULT);
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(png ? "image/png" : "text/csv")
                    .putExtra(Intent.EXTRA_TITLE,png ? "Matdaan-slip.png" : "Matdaan-part-summary.csv");
            startActivityForResult(save,SAVE);
        } catch (Exception e) { pendingFile=null; toast("This action could not be completed."); }
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request != SAVE) return;
        byte[] bytes = pendingFile;
        pendingFile=null;
        if (result!=RESULT_OK || data==null || data.getData()==null) return;
        if (bytes==null) { toast("Please download the file again."); return; }
        try (OutputStream out=getContentResolver().openOutputStream(data.getData(),"wt")) {
            if (out==null) throw new IOException();
            out.write(bytes);
            toast("Saved / सहेजा गया");
        } catch (IOException e) { toast("Could not save the file. Please try again."); }
    }
    @Override public void onBackPressed() {
        portal.evaluateJavascript("(function(){const d=document.querySelector('dialog[open]');if(d){d.close();return true}const h=document.querySelector('[data-go=home]');if(h && !document.getElementById('app').hidden && document.getElementById('view-home').hidden){h.click();return true}return false})()",value -> {
            if (!"true".equals(value)) super.onBackPressed();
        });
    }
    private void closePort() { if (channel!=null) { channel.close(); channel=null; } }
    @Override protected void onDestroy() { closePort(); portal.destroy(); super.onDestroy(); }
    public static final class Slips extends android.content.ContentProvider {
        public boolean onCreate(){return true;}
        private File file(Uri uri){
            String name=uri.getLastPathSegment();
            if(name==null || !name.matches("[a-f0-9-]{36}\\.png") || uri.getPathSegments().size()!=1) throw new IllegalArgumentException();
            return new File(new File(getContext().getCacheDir(),"slips"),name);
        }
        public android.os.ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
            if(!"r".equals(mode)) throw new FileNotFoundException();
            return android.os.ParcelFileDescriptor.open(file(uri),android.os.ParcelFileDescriptor.MODE_READ_ONLY);
        }
        public String getType(Uri uri){return "image/png";}
        public android.database.Cursor query(Uri uri,String[] cols,String selection,String[] args,String sort){
            File f=file(uri);
            if(cols==null) cols=new String[]{"_display_name","_size"};
            android.database.MatrixCursor c=new android.database.MatrixCursor(cols);
            android.database.MatrixCursor.RowBuilder row=c.newRow();
            for(String col:cols) row.add("_display_name".equals(col)?"Matdaan-slip.png":"_size".equals(col)?f.length():null);
            return c;
        }
        public Uri insert(Uri u,android.content.ContentValues v){throw new UnsupportedOperationException();}
        public int update(Uri u,android.content.ContentValues v,String s,String[] a){throw new UnsupportedOperationException();}
        public int delete(Uri u,String s,String[] a){throw new UnsupportedOperationException();}
    }
}