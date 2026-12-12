import ScratchStorage from "scratch-storage";

import defaultProject from "./default-project";
import missingProject from "./tw-missing-project";

/**
 * Wrapper for ScratchStorage which adds default web sources.
 * @todo make this more configurable
 */
// Private projects: Home passes a short-lived, project-scoped access token
// as ?bauth= when opening the editor (different origin, so it cannot read
// Home's localStorage token). Keep it for this tab session only.
export function blockaburraAuthQuery(prefix = "?") {
    try {
        const fromUrl = new URLSearchParams(location.search).get("bauth");
        const pathId = (location.pathname.match(/^\/projects\/(\d+)\/editor/) || [])[1] || "";
        if (fromUrl) {
            sessionStorage.setItem("blockaburra_bauth", fromUrl);
            sessionStorage.setItem("blockaburra_bauth_project", pathId);
        }
        // Only reuse a stored token for the project it was issued for;
        // a stale token for another project must not block loading.
        const storedFor = sessionStorage.getItem("blockaburra_bauth_project");
        const token = fromUrl ||
            (!pathId || !storedFor || storedFor === pathId
                ? sessionStorage.getItem("blockaburra_bauth") : null);
        return token ? `${prefix}bauth=${encodeURIComponent(token)}` : "";
    } catch { return ""; }
}
class Storage extends ScratchStorage {
    constructor() {
        super();
        this.cacheDefaultProject();
    }
    addOfficialScratchWebStores() {
        const die = () => {
            throw new Error("Cannot use this web store like that!!!");
        };

        this.addWebStore(
            [this.AssetType.Project],
            this.getProjectGetConfig.bind(this),
            die,
            die,
        );
        this.addWebStore(
            [
                this.AssetType.ImageVector,
                this.AssetType.ImageBitmap,
                this.AssetType.Sound,
                this.AssetType.Font,
            ],
            this.getAssetGetConfig.bind(this),
            // We set both the create and update configs to the same method because
            // storage assumes it should update if there is an assetId, but the
            // asset store uses the assetId as part of the create URI.
            die,
            die,
        );
        this.addWebStore(
            [
                this.AssetType.ImageVector,
                this.AssetType.ImageBitmap,
                this.AssetType.Sound,
            ],
            this.getScratchAssetGetConfig.bind(this),
            die,
            die,
        );
        this.addWebStore(
            [
                this.AssetType.ImageVector,
                this.AssetType.ImageBitmap,
                this.AssetType.Sound,
                this.AssetType.Font,
            ],
            this.getAssetBackupGetConfig.bind(this),
            die,
            die,
        );
    }
    setProjectHost(projectHost) {
        this.projectHost = projectHost;
    }
    setProjectToken(projectToken) {
        this.projectToken = projectToken;
    }
    setProjectID(projectId) {
        this.projectId = projectId;
    }
    getProjectGetConfig(projectAsset) {
        // projectHost ends in "projectID", so we add the equals.
        // On the main domain the login token is in localStorage; send it
        // so owners can load their private projects. bauth still works
        // as a fallback (old editor domain / shared private links).
        const url = `${this.projectHost}=${projectAsset.assetId}${blockaburraAuthQuery()}`;
        try {
            const token = localStorage.getItem("token");
            if (token) return {url, headers: {Authorization: `Bearer ${token}`}};
        } catch (e) { /* ignore */ }
        return url;
    }
    setAssetHost(assetHost) {
        this.assetHost = assetHost;
    }
    getAssetGetConfig(asset) {
        if (!this.projectId) {
            return `https://assets.scratch.mit.edu/internalapi/asset/${asset.assetId}.${asset.dataFormat}/get/`;
        }

        const url = `${this.assetHost}/${this.projectId}_${asset.assetId}.${asset.dataFormat}${blockaburraAuthQuery()}`;
        try {
            const token = localStorage.getItem("token");
            if (token) return {url, headers: {Authorization: `Bearer ${token}`}};
        } catch (e) { /* ignore */ }
        return url;
    }
    getAssetBackupGetConfig(asset) {
        if (!this.projectId) {
            return `https://assets.scratch.mit.edu/internalapi/asset/${asset.assetId}.${asset.dataFormat}/get/`;
        }

        const url = `https://blockaburra-api.blockaburra.workers.dev/api/v1/projects/backupassetget?asset_name=${this.projectId}_${asset.assetId}.${asset.dataFormat}${blockaburraAuthQuery("&")}`;
        try {
            const token = localStorage.getItem("token");
            if (token) return {url, headers: {Authorization: `Bearer ${token}`}};
        } catch (e) { /* ignore */ }
        return url;
    }
    getScratchAssetGetConfig(asset) {
        return `https://assets.scratch.mit.edu/internalapi/asset/${asset.assetId}.${asset.dataFormat}/get/`;
    }
    setTranslatorFunction(translator) {
        this.translator = translator;
        this.cacheDefaultProject();
    }
    cacheDefaultProject() {
        const defaultProjectAssets = defaultProject(this.translator);
        defaultProjectAssets.forEach((asset) =>
            this.builtinHelper._store(
                this.AssetType[asset.assetType],
                this.DataFormat[asset.dataFormat],
                asset.data,
                asset.id,
            ),
        );
        const missingProjectAssets = missingProject(this.translator);
        missingProjectAssets.forEach((asset) =>
            this.builtinHelper._store(
                this.AssetType[asset.assetType],
                this.DataFormat[asset.dataFormat],
                asset.data,
                asset.id,
            ),
        );
    }
}

const storage = new Storage();

export default storage;
