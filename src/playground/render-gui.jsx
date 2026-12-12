import React from 'react';
import GUI from '../containers/gui.jsx';

// Cloud variables live on Blockaburra's own API Worker (Durable Object
// per project) — never Scratch/TurboWarp/PenguinMod servers.
const cloudHost = 'wss://blockaburra-api.blockaburra.workers.dev/cloud';

const RenderGUI = props => (
    <GUI
        cloudHost={cloudHost}
        canSave={false}
        basePath={process.env.ROOT}
        canEditTitle
        enableCommunity
        {...props}
    />
);

export default RenderGUI;
