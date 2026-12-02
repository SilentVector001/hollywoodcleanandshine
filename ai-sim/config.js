// Where the app looks for the agent that lives (and keeps practising) in the cloud.
// The GitHub Actions workflow .github/workflows/ai-sim-train.yml writes it there.
window.AISIM_CONFIG = {
  cloudStateUrl:
    'https://raw.githubusercontent.com/SilentVector001/hollywoodcleanandshine/ai-sim-state/agent.json',
  // How often an open app re-checks the cloud for a newer brain.
  cloudRefreshMinutes: 10,
};
