package pl.trainingapp.demo;

import org.junit.Test;
import static org.junit.Assert.*;

public class ServerPolicyTest {
    @Test public void apiKeepsOriginAndQuery() {
        assertEquals(ServerPolicy.ORIGIN + "/api/mobile/analytics?mode=range&start=2026-10-01", ServerPolicy.apiUri("/api/analytics?mode=range&start=2026-10-01").toString());
        assertEquals(ServerPolicy.ORIGIN + "/api/mobile/workout-session/current", ServerPolicy.apiUri("/api/workout-session/current").toString());
    }
    @Test public void rejectsRedirectsTraversalAndForeignDestinations() {
        for (String path : new String[] {"https://evil.example/api/login", "//evil.example/api/login", "/api/../admin", "/api/%2e%2e/admin", "/api/x/../../admin", "/api/x%2fy", "/api/%252e%252e/x", "/api/x\\y", "/api//x", "/api/x#secret", "/health"}) {
            try { ServerPolicy.apiUri(path); fail("Accepted unsafe API path: " + path); }
            catch (IllegalArgumentException expected) { }
        }
    }
    @Test public void apiAllowsRegistrationAtTheConfiguredOrigin() {
        assertEquals(ServerPolicy.ORIGIN + "/api/mobile/auth/register", ServerPolicy.apiUri("/api/auth/register").toString());
    }
    @Test public void cannotReachNonMobileEndpoints() {
        for (String path : new String[] {"/api/admin/new-start", "/api/backups", "/api/profile/security", "/api/debug/state", "/api/mobile/profile"}) {
            try { ServerPolicy.apiUri(path); fail("Accepted a non-mobile route: " + path); }
            catch (IllegalArgumentException expected) { }
        }
    }
}
