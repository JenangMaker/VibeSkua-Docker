using System.Dynamic;
using System.Net;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Skua.Core.Interfaces;
using Skua.Core.Models.Items;

namespace Skua.Linux;

/// <summary>
/// The logged-in account's inventory for a remote page (the web manager's
/// Inventory tab), and equipping or unequipping its items.
///
///   GET  /inventory          slots, the player's level and membership, and
///                            each item: its slot, and whether it can be
///                            equipped or unequipped (or why not)
///   POST /inventory/equip    body {"id": 123, "equip": true|false}
///   POST /inventory/wear     body {"id": 123, "wear": true|false}: wear the
///                            item as a cosmetic, or take the cosmetic off
///
/// Cosmetics (AQW's transmog): an armor, helm, cape or weapon worn for its
/// look only (bWear, Skua's Wearing), drawn over the item really equipped in
/// that slot, which keeps its stats. The game's inventory sends wearItem with
/// the item id (its Show button; member items need membership) and
/// unwearItem with the slot (Hide), once every 1.5 s; the server's reply sets
/// the flag, which is what the wear here waits for.
///
/// The rules are the game's own (Game.toggleItemEquip and the inventory
/// panel, LPFLayoutInvShopEnh): what can be equipped is class, weapon, helm
/// and cape (enhanced), armor, pet, necklace, ground item, and usable items
/// (type Item with a link: potions and the like, in the item slot); the
/// class and the weapon cannot be unequipped; nothing changes in combat; a
/// member item needs membership and an item its level. Refused while a
/// script runs, which may depend on what is worn.
/// </summary>
public sealed partial class HostApi
{
    private object Inventory()
    {
        if (InventoryUnavailable() is { } error)
            return error;
        return InventoryState(services.GetRequiredService<IScriptInterface>());
    }

    private async Task<object> InventoryEquip(HttpListenerRequest request)
    {
        if (InventoryUnavailable() is { } error)
            return error;
        if (services.GetRequiredService<IScriptManager>().ScriptRunning)
            return new { error = "stop the script first: it may depend on what is worn" };

        EquipInput? input;
        using (var reader = new StreamReader(request.InputStream, request.ContentEncoding))
        {
            try { input = JsonSerializer.Deserialize<EquipInput>(await reader.ReadToEndAsync(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
            catch (JsonException e) { return new { error = $"bad JSON: {e.Message}" }; }
        }
        if (input is null || input.Id <= 0 || input.Equip is null)
            return new { error = "send {\"id\": <item id>, \"equip\": true or false}" };

        var bot = services.GetRequiredService<IScriptInterface>();
        var item = bot.Inventory.Items.FirstOrDefault(i => i.ID == input.Id);
        if (item is null)
            return new { error = "that item is not in the inventory" };
        if (bot.Player.InCombat)
            return new { error = "not in combat: the game does not change equipment then" };

        bool equip = input.Equip.Value;
        var (canEquip, canUnequip, why) = EquipRules(bot, item);
        if (equip && item.Equipped)
            return new { error = $"{item.Name} is already equipped" };
        if (!equip && !item.Equipped)
            return new { error = $"{item.Name} is not equipped" };
        if (equip && !canEquip || !equip && !canUnequip)
            return new { error = why ?? $"{item.Name} cannot be {(equip ? "equipped" : "unequipped")}" };

        bool usable = Usable(item);
        bool done = await Task.Run(() =>
        {
            if (equip)
            {
                if (usable)
                    bot.Inventory.EquipUsableItem(item);
                else
                    bot.Inventory.EquipItem(item.ID);
            }
            else if (usable)
            {
                // No argument: the game clears its item slot.
                bot.Flash.CallGameFunction("world.unequipUseableItem");
            }
            else
            {
                dynamic arg = new ExpandoObject();
                arg.ItemID = item.ID;
                bot.Flash.CallGameFunction("world.sendUnequipItemRequest", arg);
            }
            // Equipping waits in Skua already; both wait here for the inventory to say so.
            for (int waited = 0; waited < 5000; waited += 200)
            {
                if (bot.Inventory.Items.FirstOrDefault(i => i.ID == item.ID)?.Equipped == equip)
                    return true;
                Thread.Sleep(200);
            }
            return false;
        });

        string verb = equip ? "equipped" : "unequipped";
        // The server ignores, without a message, a class whose own requirement
        // is unmet (Void Highlord needs its badge, from quest 7651); the game's
        // inventory sends the same request and fails the same way.
        string hint = equip && item.ItemGroup?.ToLowerInvariant() == "ar"
            ? "; the server refuses some classes until their requirement is met, such as a badge: see the class's description"
            : "";
        return new
        {
            done,
            message = done ? $"{item.Name} {verb}" : $"{item.Name} was not {verb} (the game did not confirm it{hint})",
            state = InventoryState(bot),
        };
    }

    private static readonly SemaphoreSlim WearGate = new(1, 1);
    private static DateTime _lastWear;

    private async Task<object> InventoryWear(HttpListenerRequest request)
    {
        if (InventoryUnavailable() is { } error)
            return error;
        if (services.GetRequiredService<IScriptManager>().ScriptRunning)
            return new { error = "stop the script first" };

        WearInput? input;
        using (var reader = new StreamReader(request.InputStream, request.ContentEncoding))
        {
            try { input = JsonSerializer.Deserialize<WearInput>(await reader.ReadToEndAsync(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true }); }
            catch (JsonException e) { return new { error = $"bad JSON: {e.Message}" }; }
        }
        if (input is null || input.Id <= 0 || input.Wear is null)
            return new { error = "send {\"id\": <item id>, \"wear\": true or false}" };

        var bot = services.GetRequiredService<IScriptInterface>();
        var item = bot.Inventory.Items.FirstOrDefault(i => i.ID == input.Id);
        if (item is null)
            return new { error = "that item is not in the inventory" };
        if (bot.Player.InCombat)
            return new { error = "not in combat" };
        bool wear = input.Wear.Value;
        var (canWear, canUnwear, why) = CosmeticRules(bot, item);
        if (wear && !canWear || !wear && !canUnwear)
            return new { error = why ?? $"{item.Name} cannot be {(wear ? "worn as a cosmetic" : "taken off as a cosmetic")}" };

        await WearGate.WaitAsync();
        try
        {
            // The game's own cooldown for both requests.
            var wait = _lastWear.AddMilliseconds(1600) - DateTime.UtcNow;
            if (wait > TimeSpan.Zero)
                await Task.Delay(wait);
            _lastWear = DateTime.UtcNow;
            bool done = await Task.Run(() =>
            {
                string room = bot.Flash.GetGameObject("world.curRoom") ?? "1";
                string arg = wear ? item.ID.ToString() : item.ItemGroup;
                bot.Flash.CallGameFunction("sfc.sendString", $"%xt%zm%{(wear ? "wearItem" : "unwearItem")}%{room}%{arg}%");
                for (int waited = 0; waited < 5000; waited += 200)
                {
                    Thread.Sleep(200);
                    if (bot.Inventory.Items.FirstOrDefault(i => i.ID == item.ID)?.Wearing == wear)
                        return true;
                }
                return false;
            });
            string verb = wear ? "worn as a cosmetic" : "no longer worn as a cosmetic";
            return new
            {
                done,
                message = done ? $"{item.Name} {verb}" : $"{item.Name} was not {verb} (the game did not confirm it)",
                state = InventoryState(bot),
            };
        }
        finally
        {
            WearGate.Release();
        }
    }

    /// <summary>Whether the item can be worn as a cosmetic now, or taken off
    /// as one, and if not, why.</summary>
    private static (bool CanWear, bool CanUnwear, string? Why) CosmeticRules(IScriptInterface bot, InventoryItem i)
    {
        if (i.ItemGroup is not ("co" or "he" or "ba" or "Weapon"))
            return (false, false, null);
        if (i.Wearing)
            return (false, true, null);
        if (i.Equipped)
            return (false, false, "equipped: it shows when the slot has no cosmetic");
        if (i.Upgrade && !bot.Player.IsMember)
            return (false, false, "a member item");
        return (true, false, null);
    }

    private object? InventoryUnavailable()
    {
        var player = services.GetRequiredService<IScriptPlayer>();
        if (!services.GetRequiredService<Skua.Ruffle.RuffleBridge>().IsConnected || !player.LoggedIn)
            return new { error = "log in first: the inventory is the logged-in account's" };
        return null;
    }

    private static object InventoryState(IScriptInterface bot)
    {
        var items = bot.Inventory.Items;
        return new
        {
            slots = bot.Inventory.Slots,
            used = bot.Inventory.UsedSlots,
            // The misc pool, counted apart from the bag (see BankApi's PoolOf).
            misc = bot.Inventory.HasCategories ? new { slots = bot.Inventory.MiscSlots, used = bot.Inventory.MiscUsedSlots } : null,
            level = bot.Player.Level,
            member = bot.Player.IsMember,
            inCombat = bot.Player.InCombat,
            items = items.Select(i =>
            {
                var (canEquip, canUnequip, why) = EquipRules(bot, i);
                var (canWear, canUnwear, wearWhy) = CosmeticRules(bot, i);
                return new
                {
                    id = i.ID,
                    name = i.Name,
                    category = i.CategoryString,
                    slot = SlotName(i),
                    quantity = i.Quantity,
                    maxStack = i.MaxStack,
                    ac = i.Coins,
                    member = i.Upgrade,
                    equipped = i.Equipped,
                    cosmetic = i.Wearing,
                    enhancement = i.EnhancementLevel > 0 ? EnhancementName(i.EnhancementPatternID) : null,
                    level = i.EnhancementLevel,
                    proc = ProcName(i.ProcID),
                    boosts = ItemBoosts(i.Meta),
                    art = ItemArt(i),
                    canEquip,
                    canUnequip,
                    why,
                    canWear,
                    canUnwear,
                    wearWhy,
                };
            }).ToList(),
        };
    }

    // The art the manager's Preview draws an item with: its group (the eqp
    // key: ar, co, he, ba, Weapon, pe, mi), file (sFile), link (sLink) and
    // type (sType). Null for what is not worn (resources, items, houses).
    internal static object? ItemArt(InventoryItem i)
    {
        string? group = i.ItemGroup;
        if (group is not ("ar" or "co" or "he" or "ba" or "Weapon" or "pe" or "mi")
            || string.IsNullOrEmpty(i.FileLink) || string.Equals(i.FileLink, "none", StringComparison.OrdinalIgnoreCase))
            return null;
        return new { group, file = i.FileLink, link = i.FileName, type = i.CategoryString };
    }

    // A usable item: type Item with a link (sLink, Skua's FileName), as the
    // game's inventory panel decides.
    private static bool Usable(InventoryItem i) =>
        string.Equals(i.CategoryString, "Item", StringComparison.OrdinalIgnoreCase)
        && !string.IsNullOrEmpty(i.FileName) && !string.Equals(i.FileName, "none", StringComparison.OrdinalIgnoreCase);

    private static string? SlotName(InventoryItem i) => i.ItemGroup?.ToLowerInvariant() switch
    {
        "ar" => "Class",
        "weapon" => "Weapon",
        "co" => "Armor",
        "he" => "Helm",
        "ba" => "Cape",
        "pe" => "Pet",
        "am" => "Necklace",
        "mi" => "Ground",
        _ => Usable(i) ? "Item" : null,
    };

    /// <summary>Whether the game would equip or unequip this item now, and if
    /// not, why (for the page to show).</summary>
    private static (bool CanEquip, bool CanUnequip, string? Why) EquipRules(IScriptInterface bot, InventoryItem i)
    {
        string? slot = i.ItemGroup?.ToLowerInvariant();
        bool usable = Usable(i);
        string link = (i.FileName ?? "").ToLowerInvariant();
        if (usable && link is "elixir" or "tonic")
            return (false, false, "elixirs and tonics are used, not equipped");
        bool wearable = usable || slot is "weapon" or "he" or "ar" or "ba" or "co" or "pe" or "am" or "mi";
        if (!wearable)
            return (false, false, null);

        bool canUnequip = i.Equipped && slot is not ("weapon" or "ar");
        string? why = i.Equipped && !canUnequip ? "the class and the weapon cannot be unequipped, only replaced" : null;
        if (i.Equipped)
            return (false, canUnequip, why);

        if (i.Upgrade && !bot.Player.IsMember)
            return (false, false, "a member item");
        // As the game checks it: the enhancement's level against the player's.
        if (i.EnhancementLevel > bot.Player.Level)
            return (false, false, $"needs level {i.EnhancementLevel}");
        if (!usable && slot is "weapon" or "he" or "ar" or "ba" && i.EnhancementLevel <= 0)
            return (false, false, "needs an enhancement first");
        return (true, false, null);
    }

    private sealed record EquipInput(int Id, bool? Equip);
    private sealed record WearInput(int Id, bool? Wear);
}
