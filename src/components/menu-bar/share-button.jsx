import classNames from 'classnames';
import { connect } from 'react-redux';
import { injectIntl } from 'react-intl';
import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';
import JSZip from 'jszip';
import { jsonToProtobuf } from 'pmp-protobuf';
import Button from '../button/button.jsx';
import { setProjectChanged, setProjectUnchanged } from '../../reducers/project-changed';

import loadingIcon from './share-loading.svg';
import styles from './share-button.css';

// Blockaburra save model (Scratch-style):
// - Signed-in work autosaves privately to your account while editing.
// - Share publishes the project; Unshare makes it private again.
// - Remixing someone else's project saves your own private copy first.
// The editor runs on the main domain (/projects/editor), so it can read
// Home's localStorage login token. On the old editor domain there is no
// token, so saving prompts you to sign in / use the main-domain editor.
const API_URL = 'https://blockaburra-api.blockaburra.workers.dev';
const HOME_URL = 'https://blockaburra.pages.dev';
const MAX_PROJECT_BYTES = 5000000;
const AUTOSAVE_DELAY_MS = 8000;

const getToken = () => {
    try { return localStorage.getItem('token'); } catch (e) { return null; }
};
const getStoredUsername = () => {
    try { return localStorage.getItem('username'); } catch (e) { return null; }
};
const dataUrlToBlob = dataUrl => {
    const parts = dataUrl.split(',');
    const mime = (parts[0].match(/:(.*?);/) || [])[1] || 'image/png';
    const binary = atob(parts[1] || '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
};
const getProjectThumbnail = () => new Promise(resolve => {
    let done = false;
    const finish = uri => {
        if (!done) {
            done = true;
            resolve(uri ? dataUrlToBlob(uri) : null);
        }
    };
    try {
        window.vm.renderer.requestSnapshot(finish);
        window.vm.renderer.draw();
    } catch (e) {
        finish(null);
    }
    setTimeout(() => finish(null), 1500);
});

class ShareButton extends React.Component {
    constructor(props) {
        super(props);
        bindAll(this, [
            'handleMessageEvent',
            'wrapperEventHandler',
            'onShareClick',
            'onStatusClick',
            'handleBeforeUnload'
        ]);
        this.state = {
            loading: false,
            imageUri: '',
            status: '',
            savedProjectId: null,
            isPublic: null
        };
        this.autosaveTimer = null;
        this.savePromise = null;
        this.lastSaveFailedAt = 0;
    }
    componentDidMount() {
        window.addEventListener('message', this.wrapperEventHandler);
        window.addEventListener('beforeunload', this.handleBeforeUnload);
        if (!getToken()) {
            this.setState({ status: 'Sign in to save' });
        }
    }
    componentDidUpdate(prevProps) {
        // Navigating to a different project resets save/share state.
        if (this.props.projectId !== prevProps.projectId &&
            String(this.props.projectId) !== String(this.state.savedProjectId)) {
            this.setState({
                savedProjectId: null,
                isPublic: null,
                status: getToken() ? '' : 'Sign in to save'
            });
        }
        const becameChanged = this.props.projectChanged && !prevProps.projectChanged;
        const titleChanged = this.props.projectTitle !== prevProps.projectTitle;
        if ((becameChanged || titleChanged) && this.props.projectChanged) {
            this.scheduleAutosave();
        }
        // Learn public/private state once project metadata arrives.
        if (this.state.isPublic === null &&
            typeof this.props.extraProjectInfo?.isPublic === 'boolean' &&
            this.currentProjectId()) {
            this.setState({ isPublic: this.props.extraProjectInfo.isPublic });
        }
    }
    componentWillUnmount() {
        window.removeEventListener('message', this.wrapperEventHandler);
        window.removeEventListener('beforeunload', this.handleBeforeUnload);
        if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    }

    handleBeforeUnload(e) {
        // Warn about unsaved work (anonymous, or autosave still pending).
        if (this.props.projectChanged || this.state.loading) {
            e.preventDefault();
            e.returnValue = '';
        }
    }
    wrapperEventHandler(e) {
        this.handleMessageEvent(e);
    }
    async handleMessageEvent(e) {
        // Packager integration: Home asks for the current project/image.
        if (e.origin !== HOME_URL && e.origin !== 'https://blockaburra.is-a.dev' &&
            e.origin !== location.origin) {
            return;
        }
        if (!e.data || !e.data.p4 || e.data.p4.type !== 'validate') return;
        const thumbnail = await getProjectThumbnail();
        if (thumbnail) {
            const reader = new FileReader();
            reader.onload = () => e.source.postMessage(
                { p4: { type: 'image', uri: reader.result } }, e.origin);
            reader.readAsDataURL(thumbnail);
        }
        const blob = await window.vm.saveProjectSb3();
        const reader = new FileReader();
        reader.onload = () => {
            e.source.postMessage({ p4: { type: 'project', uri: reader.result } }, e.origin);
            e.source.postMessage({ p4: { type: 'finished' } }, e.origin);
        };
        reader.readAsDataURL(blob);
    }

    currentProjectId() {
        if (this.state.savedProjectId) return String(this.state.savedProjectId);
        const id = this.props.projectId;
        return id && id !== '0' ? String(id) : null;
    }
    myUsername() {
        return getStoredUsername() ||
            (this.props.usernameLoggedIn ? this.props.username : null);
    }
    isOwnProject() {
        if (this.state.savedProjectId) return true;
        const id = this.currentProjectId();
        if (!id) return true; // brand new project
        const author = this.props.extraProjectInfo?.author;
        const me = this.myUsername();
        return Boolean(author && me && author.toLowerCase() === me.toLowerCase());
    }
    isRemixOfOther() {
        return Boolean(this.currentProjectId()) && !this.isOwnProject();
    }

    scheduleAutosave() {
        if (!getToken() || !this.isOwnProject()) return;
        if (Date.now() - this.lastSaveFailedAt < 60000) return;
        if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
        this.autosaveTimer = setTimeout(() => {
            this.autosaveTimer = null;
            this.saveProject().catch(() => {});
        }, AUTOSAVE_DELAY_MS);
    }

    async buildProjectForm() {
        const blob = await window.vm.saveProjectSb3();
        const zip = await JSZip.loadAsync(blob);
        const projectJsonFile = zip.file('project.json');
        if (!projectJsonFile) throw new Error('Project has no project.json');
        const projectJSON = JSON.parse(await projectJsonFile.async('text'));
        const protobuf = jsonToProtobuf(projectJSON);
        const form = new FormData();
        let total = protobuf.length || protobuf.byteLength || 0;
        const assetFiles = [];
        zip.forEach((relativePath, file) => {
            if (!file.dir && relativePath !== 'project.json') assetFiles.push(file);
        });
        for (const file of assetFiles) {
            const assetBlob = await file.async('blob');
            total += assetBlob.size;
            form.append('assets', assetBlob, file.name);
        }
        const thumbnail = await getProjectThumbnail();
        if (thumbnail) {
            total += thumbnail.size;
            form.append('thumbnail', thumbnail, 'thumbnail.png');
        }
        if (total > MAX_PROJECT_BYTES) {
            throw new Error('Project is too large to save (5 MB limit). ' +
                'Try removing large sounds or costumes.');
        }
        form.append('jsonFile', new Blob([protobuf]));
        form.append('title', this.props.projectTitle || 'Untitled project');
        return form;
    }

    // Save privately (new project) or update our existing project,
    // preserving its current public/private state on update.
    saveProject() {
        if (this.savePromise) return this.savePromise;
        const token = getToken();
        if (!token || !window.vm) return Promise.resolve(null);
        this.setState({ loading: true, status: 'Saving…' });
        // Mark unchanged up front so edits made during the save are
        // noticed and autosaved again; restored if the save fails.
        this.props.onProjectUnchanged();
        this.savePromise = (async () => {
            try {
                const form = await this.buildProjectForm();
                const existingId = this.state.savedProjectId ||
                    (this.isOwnProject() ? this.currentProjectId() : null);
                let endpoint;
                if (existingId) {
                    endpoint = `${API_URL}/api/v1/projects/updateProject`;
                    form.append('projectID', existingId);
                    // No private/instructions/notes fields: the API keeps
                    // the project's current visibility and descriptions.
                } else {
                    endpoint = `${API_URL}/api/v1/projects/uploadProject`;
                    form.append('instructions', '');
                    form.append('notes', '');
                    form.append('private', 'true');
                    const remixId = this.isRemixOfOther() ? this.currentProjectId() : '';
                    form.append('remix', remixId || '');
                }
                const res = await fetch(endpoint, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}` },
                    body: form
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || data.error) {
                    throw new Error(data.message || data.error || `Save failed (${res.status})`);
                }
                const id = data.id || existingId;
                const wasNew = !existingId;
                this.setState({
                    loading: false,
                    savedProjectId: id,
                    isPublic: wasNew ? false : this.state.isPublic,
                    status: 'Saved'
                });
                if (wasNew && location.pathname.startsWith('/projects/')) {
                    history.replaceState(null, null, `/projects/${id}/editor`);
                }
                return id;
            } catch (err) {
                this.lastSaveFailedAt = Date.now();
                this.props.onProjectChanged();
                this.setState({ loading: false, status: 'Save failed' });
                throw err;
            } finally {
                this.savePromise = null;
            }
        })();
        return this.savePromise;
    }

    async setShared(shared, idOverride) {
        const token = getToken();
        const id = idOverride || this.currentProjectId();
        if (!token || !id) return;
        const form = new FormData();
        form.append('projectID', id);
        form.append('title', this.props.projectTitle || 'Untitled project');
        form.append('private', shared ? 'false' : 'true');
        const res = await fetch(`${API_URL}/api/v1/projects/updateProject`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: form
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) {
            throw new Error(data.message || data.error || `Share failed (${res.status})`);
        }
        this.setState({
            isPublic: shared,
            status: shared ? 'Shared' : 'Saved (private)'
        });
    }

    async onShareClick() {
        if (this.state.loading) return;
        if (!getToken()) {
            const onMainDomain = location.origin === HOME_URL;
            alert(onMainDomain
                ? 'Sign in to Blockaburra to save and share your project. ' +
                  'Your work here is not saved yet.'
                : 'Saving now happens in the editor on the main Blockaburra ' +
                  'site, where you are signed in. Open blockaburra.pages.dev ' +
                  'and press Create. Your work here is not saved yet.');
            window.open(`${HOME_URL}/signin`, '_blank');
            return;
        }
        this.setState({ loading: true });
        try {
            if (this.isRemixOfOther()) {
                // Remix: save our own private copy, credited to the original.
                await this.saveProject();
                this.setState({ status: 'Saved (private) — press Share to publish' });
                return;
            }
            // Make sure the latest work is saved before toggling sharing.
            let id = this.currentProjectId();
            if (this.props.projectChanged || !id) {
                id = await this.saveProject();
            }
            await this.setShared(this.state.isPublic !== true, id);
        } catch (err) {
            alert(`Could not save/share: ${err.message || err}`);
        } finally {
            this.setState({ loading: false });
        }
    }
    onStatusClick() {
        if (getToken() && this.isOwnProject() && !this.state.loading) {
            this.saveProject().catch(err => alert(`Could not save: ${err.message || err}`));
        }
    }

    render() {
        const remix = this.isRemixOfOther();
        const shared = this.state.isPublic === true;
        const label = remix ? 'Remix' : (shared ? 'Unshare' : 'Share');
        const status = this.state.status ||
            (getToken() ? '' : 'Sign in to save');
        return (
            <span className={styles.shareWrapper}>
                {status ? (
                    <span
                        className={styles.saveStatus}
                        onClick={this.onStatusClick}
                        title={getToken() ? 'Autosaves privately to your account. Click to save now.' : ''}
                    >
                        {status}
                    </span>
                ) : null}
                <Button
                    className={classNames(
                        this.props.className,
                        styles.shareButton,
                        { [styles.shareButtonIsShared]: shared },
                        { [styles.disabled]: this.state.loading }
                    )}
                    onClick={this.onShareClick}
                >
                    <div className={classNames(styles.shareContent)}>
                        {label}
                        {this.state.loading ? (
                            <img
                                className={classNames(styles.icon)}
                                draggable={false}
                                src={loadingIcon}
                                height={20}
                                width={20}
                            />
                        ) : null}
                    </div>
                </Button>
            </span>
        );
    }
}

ShareButton.propTypes = {
    className: PropTypes.string,
    isShared: PropTypes.bool,
    projectTitle: PropTypes.string,
    projectId: PropTypes.string,
    projectChanged: PropTypes.bool,
    onProjectChanged: PropTypes.func,
    onProjectUnchanged: PropTypes.func,
    extraProjectInfo: PropTypes.shape({
        accepted: PropTypes.bool,
        isRemix: PropTypes.bool,
        remixId: PropTypes.number,
        tooLarge: PropTypes.bool,
        author: PropTypes.string,
        isPublic: PropTypes.bool,
        releaseDate: PropTypes.shape(Date),
        isUpdated: PropTypes.bool
    }),
    username: PropTypes.string,
    usernameLoggedIn: PropTypes.bool
};

const mapStateToProps = state => ({
    projectTitle: state.scratchGui.projectTitle,
    projectId: state.scratchGui.projectState.projectId,
    projectChanged: state.scratchGui.projectChanged,
    extraProjectInfo: state.scratchGui.tw.extraProjectInfo,
    username: state.scratchGui.tw.username,
    usernameLoggedIn: state.scratchGui.tw.usernameLoggedIn
});

const mapDispatchToProps = dispatch => ({
    onProjectChanged: () => dispatch(setProjectChanged()),
    onProjectUnchanged: () => dispatch(setProjectUnchanged())
});

export default injectIntl(connect(
    mapStateToProps,
    mapDispatchToProps
)(ShareButton));
