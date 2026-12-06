using Skua.Core.Interfaces;

namespace Skua.Linux;

/// <summary>
/// Where a logged-out tab is on its way into the game, for /status (the web
/// manager's badge): "game loading", "login screen", "signing in", "server
/// select", "joining server", "loading map".
/// <para>
/// The stage is read from the game itself (the login form, the server list,
/// the map name), so it holds whoever logs in: NativeSession's auto-login and
/// relogin, Skua's own relogin (the manager's Log in button, AutoRelogin) or a
/// person clicking in the game. Those that log in through here also say who
/// they are (Begin), the step they wait on, and why they gave up (Fail).
/// </para>
/// <para>
/// The reads are two or three calls into the game, made only while the tab is
/// logged out or still loading its first map: a tab in the game costs nothing.
/// </para>
/// </summary>
public static class LoginState
{
    private static readonly object Lock = new();
    private static string? _by;
    private static string? _step;
    private static string? _error;
    private static DateTime _errorAt;
    private static DateTime? _reloginAt;
    private static string? _stage;
    private static DateTime _stageSince = DateTime.UtcNow;
    private static bool _mapSeen;

    /// <summary>A login starts: <paramref name="by"/> is shown as who logs in.</summary>
    public static void Begin(string by)
    {
        lock (Lock)
        {
            _by = by;
            _step = null;
            _error = null;
            _reloginAt = null;
        }
    }

    /// <summary>The step the login now waits on (one of the stage names).</summary>
    public static void Step(string step)
    {
        lock (Lock)
            _step = step;
    }

    /// <summary>The login gave up; the reason shows until the next login or the game.</summary>
    public static void Fail(string error)
    {
        lock (Lock)
        {
            _error = error;
            _errorAt = DateTime.UtcNow;
            _by = null;
            _step = null;
        }
    }

    /// <summary>The login is over (in the game, or handed on).</summary>
    public static void End()
    {
        lock (Lock)
        {
            _by = null;
            _step = null;
        }
    }

    /// <summary>When NativeSession logs back in if Skua's AutoRelogin has not (null: no wait).</summary>
    public static void ReloginAt(DateTime? at)
    {
        lock (Lock)
            _reloginAt = at;
    }

    /// <summary>
    /// The login part of /status: null while the tab is in the game, else the
    /// stage, how long it has been there, who is logging in and the last failure.
    /// </summary>
    public static object? Read(IFlashUtil flash, bool connected, bool loggedIn)
    {
        string? stage;
        try
        {
            stage = Observe(flash, connected, loggedIn);
        }
        catch
        {
            stage = connected ? null : "game loading";
        }
        lock (Lock)
        {
            if (stage is null)
            {
                if (_mapSeen)
                {
                    _error = null;
                    _stage = null;
                }
                return null;
            }
            if (stage != _stage)
            {
                _stage = stage;
                _stageSince = DateTime.UtcNow;
            }
            var now = DateTime.UtcNow;
            return new
            {
                stage,
                seconds = (int)(now - _stageSince).TotalSeconds,
                by = _by,
                step = _step,
                error = _error,
                errorAgo = _error is null ? (int?)null : (int)(now - _errorAt).TotalSeconds,
                reloginIn = _reloginAt is { } at && at > now ? (int)Math.Ceiling((at - now).TotalSeconds) : (int?)null,
            };
        }
    }

    private static string? Observe(IFlashUtil flash, bool connected, bool loggedIn)
    {
        if (!connected)
        {
            _mapSeen = false;
            return "game loading";
        }
        if (loggedIn)
        {
            // Logged in, but the first map is still on its way. Once it is there the
            // map is not read again until the next logout.
            if (_mapSeen)
                return null;
            if (flash.GetGameObject("world.strMapName") is { Length: > 2 })
            {
                _mapSeen = true;
                return null;
            }
            return "loading map";
        }
        _mapSeen = false;
        // The server list sits on top of the login form, so it is checked first.
        if (!flash.IsNull("mcLogin.sl.iList") && flash.GetGameObject<int>("mcLogin.sl.iList.numChildren", 0) > 0)
            return "server select";
        string? step;
        lock (Lock)
            step = _step;
        if (!flash.IsNull("mcLogin.ni"))
            return step == "signing in" ? "signing in" : "login screen";
        // No login form and no server list: the game client is still loading, or a
        // server was picked and the game is connecting to it.
        return step == "joining server" || _stage is "server select" or "joining server" ? "joining server" : "game loading";
    }
}
