// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

namespace Omnesis.Desktop.Shared.Client;

public sealed record Asset(string Mime, byte[] Data);

/// <summary>Images by the identifier that nodes refer to. Used from the interface thread only.</summary>
public sealed class AssetStore
{
    private readonly Dictionary<string, Asset> assets = [];

    public Asset? Find(string? id) => id is not null && assets.TryGetValue(id, out Asset? asset) ? asset : null;

    internal void Add(string id, Asset asset) => assets[id] = asset;

    internal void Remove(string id) => assets.Remove(id);

    internal void Clear() => assets.Clear();
}
