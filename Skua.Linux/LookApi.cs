using Microsoft.Extensions.DependencyInjection;
using Newtonsoft.Json.Linq;
using Skua.Core.Interfaces;

namespace Skua.Linux;

/// <summary>
/// What the logged-in character looks like, for the web manager's Preview:
/// enough to draw it with AQW's own character viewer (characterB.swf, the
/// one account.aq.com's character page runs in Ruffle) in the browser.
///
///   GET /look    gender, hair, the six colors, whether helm and cape show
///                (showHelm, showCloak, ia1), and each slot's art as the
///                game shows it now
///
/// slots come from world.myAvatar.objData.eqp, what the avatar is drawn
/// with (a worn cosmetic shows there, not the item under it): class (ar),
/// armor (co), helm (he), cape (ba), weapon (Weapon), pet (pe) and ground
/// item (mi); each has file (sFile), link (sLink), type (sType), id and the
/// item's name when it is in the inventory. Only the look is returned: the
/// object also holds account details, which stay out.
///
/// AQW's cosmetics (transmog): an inventory item worn for its look only
/// (bWear, Skua's Wearing) is drawn in its slot over the item really
/// equipped there (bEquip), which keeps its stats. The game allows it for the
/// weapon, helm, cape and armor (Avatar.initInventory's costume slots). For
/// those four, equipped has the item really equipped and cosmetics the one
/// worn for its look (null: none), so the viewer can draw either: it takes
/// the cosmetic set as strCust*Name/File/Link (its Cosmetics button), as
/// account.aq.com's character page passes it.
/// </summary>
public sealed partial class HostApi
{
    private static readonly (string Key, string Slot)[] CosmeticSlots =
    {
        ("co", "armor"), ("he", "helm"), ("ba", "cape"), ("Weapon", "weapon"),
    };

    private static object? LookItem(Skua.Core.Models.Items.InventoryItem? i) => i is null || ItemArt(i) is null ? null : new
    {
        id = i.ID,
        name = i.Name,
        file = i.FileLink,
        link = i.FileName,
        type = i.CategoryString,
    };

    private static readonly (string Key, string Slot)[] LookSlots =
    {
        ("ar", "class"), ("co", "armor"), ("he", "helm"), ("ba", "cape"),
        ("Weapon", "weapon"), ("pe", "pet"), ("mi", "misc"),
    };

    private object Look()
    {
        if (InventoryUnavailable() is not null)
            return new { error = "log in first: the look is the logged-in account's" };
        var bot = services.GetRequiredService<IScriptInterface>();
        var flash = services.GetRequiredService<IFlashUtil>();

        T Get<T>(string key, T fallback) => flash.GetGameObject($"world.myAvatar.objData.{key}", fallback);
        var eqp = flash.GetGameObject<Dictionary<string, JToken>>("world.myAvatar.objData.eqp") ?? new();
        var items = bot.Inventory.Items;

        var slots = new Dictionary<string, object?>();
        foreach (var (key, slot) in LookSlots)
        {
            if (!eqp.TryGetValue(key, out JToken? e) || e is not JObject o)
            {
                slots[slot] = null;
                continue;
            }
            int id = o.Value<int?>("ItemID") ?? 0;
            slots[slot] = new
            {
                id,
                name = items.FirstOrDefault(i => i.ID == id)?.Name,
                file = o.Value<string>("sFile"),
                link = o.Value<string>("sLink"),
                type = o.Value<string>("sType"),
            };
        }

        var equipped = new Dictionary<string, object?>();
        var cosmetics = new Dictionary<string, object?>();
        foreach (var (key, slot) in CosmeticSlots)
        {
            var real = items.FirstOrDefault(i => i.Equipped && i.ItemGroup == key);
            var look = items.FirstOrDefault(i => i.Wearing && i.ItemGroup == key && i.ID != real?.ID);
            equipped[slot] = LookItem(real);
            cosmetics[slot] = LookItem(look);
        }

        return new
        {
            name = bot.Player.Username,
            level = bot.Player.Level,
            gender = Get("strGender", "M"),
            hair = new { file = Get("strHairFilename", ""), name = Get("strHairName", "") },
            colors = new
            {
                skin = Get("intColorSkin", 0),
                hair = Get("intColorHair", 0),
                eye = Get("intColorEye", 0),
                @base = Get("intColorBase", 0),
                trim = Get("intColorTrim", 0),
                accessory = Get("intColorAccessory", 0),
            },
            showHelm = Get("showHelm", true),
            showCloak = Get("showCloak", true),
            // The account's flags; the viewer hides the cape, helm and pet
            // when bits 0, 1 and 2 are set.
            ia1 = Get("ia1", 0L),
            slots,
            equipped,
            cosmetics,
        };
    }
}
