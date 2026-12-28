package in.matdaan.client;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Use the system browser's session, offline storage, downloads and Android shares. */
public final class PortalActivity extends Activity {
    private static final String PORTAL = "https://matdaan-electoral-api.onrender.com/";
    private static final Pattern INVITE = Pattern.compile(Pattern.quote(PORTAL)
            + "#access=([A-Za-z0-9_-]{43})(?=$|\\s|%20|Key:)");
    private static final int INK = Color.rgb(31, 61, 52);
    private EditText link;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.rgb(249, 248, 241));
        LinearLayout form = new LinearLayout(this);
        form.setGravity(Gravity.CENTER_VERTICAL);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(24);
        form.setPadding(pad, pad, pad, pad);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        scroll.addView(form);
        ImageView mark = new ImageView(this);
        mark.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));
        form.addView(mark, dp(48), dp(48));
        form.addView(text("Matdaan / मतदान", 26));
        form.addView(text("Open your voter directory / मतदाता सूची खोलें", 16));
        Button open = button("Open Matdaan / पोर्टल खोलें");
        open.setOnClickListener(v -> launch(PORTAL));
        form.addView(open);
        TextView hint = text("First time here? Paste the private link from your administrator, then enter your key in the portal.", 14);
        hint.setPadding(0, dp(24), 0, dp(8));
        form.addView(hint);
        link = new EditText(this);
        link.setSingleLine();
        link.setSaveEnabled(false);
        link.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        link.setHint("Private link / निजी लिंक");
        form.addView(link);
        Button activate = button("Use private link / लिंक खोलें");
        activate.setOnClickListener(v -> openInvite());
        form.addView(activate);
        setContentView(scroll);
        if (Intent.ACTION_SEND.equals(getIntent().getAction())) {
            String shared = getIntent().getStringExtra(Intent.EXTRA_TEXT);
            if (shared != null) {
                Matcher match = INVITE.matcher(shared);
                if (match.find()) link.setText(PORTAL + "#access=" + match.group(1));
                else link.setError("Share a private Matdaan client link");
            }
        }
    }

    private void openInvite() {
        Matcher match = INVITE.matcher(link.getText().toString().trim());
        if (!match.find()) {
            link.setError("Enter the private Matdaan link provided by your administrator");
            return;
        }
        launch(PORTAL + "#access=" + match.group(1));
    }

    private void launch(String address) {
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(address));
        Bundle extras = new Bundle();
        extras.putBinder("android.support.customtabs.extra.SESSION", null);
        browser.putExtras(extras);
        browser.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", INK);
        try {
            startActivity(browser);
            link.setText("");
        } catch (ActivityNotFoundException missingBrowser) {
            link.setError("Install or enable a web browser to open the portal.");
        }
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(INK);
        view.setPadding(0, dp(8), 0, dp(8));
        return view;
    }

    private Button button(String value) {
        Button button = new Button(this);
        button.setAllCaps(false);
        button.setText(value);
        return button;
    }
}
