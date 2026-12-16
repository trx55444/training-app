package pl.trainingapp.demo;

import java.net.URI;
import java.util.Locale;
import java.util.Arrays;
import java.util.List;

/** API requests are restricted to the configured build-time origin and mobile routes. */
public final class ServerPolicy {
    public static final String ORIGIN = BuildConfig.TRAINING_SERVER_URL;
    private static final List<String> MOBILE_PATHS = Arrays.asList("/api/health", "/api/auth/login", "/api/auth/register", "/api/auth/logout", "/api/dashboard", "/api/plan", "/api/profile", "/api/profile/measurements", "/api/progress", "/api/history", "/api/analytics", "/api/workout-session/start", "/api/workout-session/current", "/api/workout-session/progress", "/api/workout-session/complete");
    private ServerPolicy() {}

    public static URI apiUri(String path) {
        if (path == null || !path.startsWith("/api/") || path.contains("\\")) throw new IllegalArgumentException("Invalid API path");
        URI relative = URI.create(path);
        String decoded = relative.getPath();
        if (relative.isAbsolute() || relative.getRawAuthority() != null || relative.getFragment() != null ||
            !decoded.startsWith("/api/") || decoded.contains("\\") || decoded.contains("//") ||
            !relative.normalize().getPath().equals(decoded)) throw new IllegalArgumentException("Invalid API path");
        // Encoded separators/dot traversal can be decoded again by upstreams.
        String raw = relative.getRawPath().toLowerCase(Locale.ROOT);
        if (raw.contains("%2e") || raw.contains("%2f") || raw.contains("%5c") || raw.contains("%25"))
            throw new IllegalArgumentException("Invalid encoded API path");
        if (!MOBILE_PATHS.contains(decoded)) throw new IllegalArgumentException("Not a mobile endpoint");
        return URI.create(ORIGIN + "/api/mobile/" + relative.toString().substring(5));
    }
}
