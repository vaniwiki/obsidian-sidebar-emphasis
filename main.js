/*
 * Sidebar Emphasis - Word Cloud of Italicized Terms from Purports
 *
 * Extracts italic text from the Purport section onwards and displays
 * them as a scaled word cloud in the sidebar. Click to jump uses
 * Obsidian's scroll API to handle lazy-rendered reading views.
 */

const { Plugin, ItemView, MarkdownView } = require('obsidian');

const VIEW_TYPE = 'sidebar-emphasis';

// ─────────────────────────────────────────────────────────────────────────────
// PARSER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract italic spans from Purport section onwards.
 * Returns array of { text, line }.
 */
function parseItalics(content) {
	const lines = content.split('\n');
	const results = [];
	let inFrontmatter = false;
	let inCodeBlock = false;
	let inPurport = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const trimmed = line.trim();

		if (i === 0 && trimmed === '---') { inFrontmatter = true; continue; }
		if (inFrontmatter) {
			if (trimmed === '---') inFrontmatter = false;
			continue;
		}

		if (trimmed.startsWith('```')) { inCodeBlock = !inCodeBlock; continue; }
		if (inCodeBlock) continue;

		if (/^## Purport\s*$/.test(trimmed)) { inPurport = true; continue; }
		if (!inPurport) continue;

		if (trimmed.startsWith('<!--')) continue;

		const re = /(?<!\*)\*([^*]+)\*(?!\*)/g;
		let m;
		while ((m = re.exec(line)) !== null) {
			let text = m[1]
				.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
				.replace(/\[\[([^\]]+)\]\]/g, '$1')
				.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
				.trim()
				.replace(/[.,;:!?]+$/, '');
			if (text.length > 0) results.push({ text, line: i });
		}
	}

	return results;
}

/**
 * Build cloud data with line numbers preserved.
 * Returns array of { text, count, lines } sorted by count desc.
 */
function buildCloud(items) {
	const map = new Map();
	for (const item of items) {
		const key = item.text.toLowerCase();
		if (map.has(key)) {
			const entry = map.get(key);
			entry.count++;
			entry.lines.push(item.line);
		} else {
			map.set(key, { text: item.text, count: 1, lines: [item.line] });
		}
	}
	return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

// ─────────────────────────────────────────────────────────────────────────────
// SIDEBAR VIEW
// ─────────────────────────────────────────────────────────────────────────────

class SidebarEmphasisView extends ItemView {
	constructor(leaf, plugin) {
		super(leaf);
		this.plugin = plugin;
		this._rendering = false;
		this._lastFile = null;
		this._clickIndex = {};
		this._lastHighlight = null;
	}

	getViewType() { return VIEW_TYPE; }
	getDisplayText() { return 'Emphasis'; }
	getIcon() { return 'italic'; }

	async onOpen() {
		this.contentEl.addClass('sidebar-emphasis-view');
		this.render();
	}

	async onClose() { this.contentEl.empty(); }

	/**
	 * Jump to an italic term using Obsidian's scroll API (handles lazy rendering).
	 * Cycles through occurrences on repeated clicks.
	 */
	_jumpToEmphasis(text, lines) {
		// Cycle through line numbers for this term
		const key = text.toLowerCase();
		const idx = (this._clickIndex[key] || 0) % lines.length;
		this._clickIndex[key] = idx + 1;
		const targetLine = lines[idx];

		// Find the markdown leaf in the center pane
		let mdLeaf = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (!mdLeaf && leaf.view instanceof MarkdownView) {
				// Only pick leaves in the root split (center pane)
				if (leaf.getRoot() === this.app.workspace.rootSplit) {
					mdLeaf = leaf;
				}
			}
		});
		if (!mdLeaf) return;

		const view = mdLeaf.view;
		const needle = text.toLowerCase();

		// Try multiple scroll approaches to handle lazy rendering
		// Approach 1: currentMode.applyScroll (reading mode renderer)
		if (view.currentMode?.applyScroll) {
			view.currentMode.applyScroll(targetLine);
		}
		// Approach 2: setEphemeralState (generic)
		view.setEphemeralState({ line: targetLine });

		// Wait for render, clear Obsidian's flash, highlight <em>
		setTimeout(() => {
			const container = view.containerEl;
			container.querySelectorAll('.is-flashing').forEach(el =>
				el.classList.remove('is-flashing')
			);
			this._highlightEm(container, needle);
		}, 200);
	}

	/**
	 * Find and flash-highlight the first matching <em> in the visible area.
	 */
	_highlightEm(container, needle) {
		if (!container) return;

		// Clear previous
		if (this._lastHighlight) {
			this._lastHighlight.style.background = '';
			this._lastHighlight = null;
		}

		const emEls = container.querySelectorAll('em');
		// Find the one closest to the center of the viewport
		const viewportCenter = window.innerHeight / 2;
		let bestEm = null;
		let bestDist = Infinity;

		for (const em of emEls) {
			if (!em.textContent.toLowerCase().includes(needle)) continue;
			const rect = em.getBoundingClientRect();
			// Only consider elements actually rendered (non-zero size)
			if (rect.height === 0) continue;
			const dist = Math.abs(rect.top + rect.height / 2 - viewportCenter);
			if (dist < bestDist) {
				bestDist = dist;
				bestEm = em;
			}
		}

		if (!bestEm) return;

		bestEm.style.transition = 'background 0.2s';
		bestEm.style.background = 'var(--text-highlight-bg)';
		this._lastHighlight = bestEm;
		setTimeout(() => {
			if (this._lastHighlight === bestEm) {
				bestEm.style.background = '';
				this._lastHighlight = null;
			}
		}, 2000);
	}

	async render() {
		const file = this.app.workspace.getActiveFile();
		const filePath = file?.path || null;

		if (this._rendering) return;
		if (filePath === this._lastFile && this.contentEl.childElementCount > 0) return;

		this._rendering = true;
		this._lastFile = filePath;
		this._clickIndex = {};
		this.contentEl.empty();

		if (!file || file.extension !== 'md') {
			this.contentEl.createDiv({ cls: 'se-empty', text: 'No markdown file open' });
			this._rendering = false;
			return;
		}

		const content = await this.app.vault.read(file);
		const items = parseItalics(content);

		if (items.length === 0) {
			this.contentEl.createDiv({ cls: 'se-empty', text: 'No italicized text in purport' });
			this._rendering = false;
			return;
		}

		const cloud = buildCloud(items);
		const maxCount = cloud[0]?.count || 1;
		const minCount = cloud[cloud.length - 1]?.count || 1;

		// Header
		const header = this.contentEl.createDiv({ cls: 'se-header' });
		header.createSpan({ cls: 'se-count', text: `${cloud.length}` });
		header.createSpan({ text: ` terms` });

		// Cloud
		const cloudEl = this.contentEl.createDiv({ cls: 'se-cloud' });

		for (const entry of cloud) {
			const tag = cloudEl.createSpan({ cls: 'se-tag' });
			tag.setText(entry.text);

			const ratio = maxCount > minCount
				? (entry.count - minCount) / (maxCount - minCount)
				: 0.5;
			tag.style.fontSize = `${0.75 + ratio * 0.75}em`;

			if (entry.count > 1) {
				tag.setAttribute('aria-label', `${entry.count} occurrences`);
			}

			tag.addEventListener('click', (evt) => {
				evt.stopPropagation();
				this._jumpToEmphasis(entry.text, entry.lines);
			});
		}

		this._rendering = false;
	}

	forceRender() {
		this._lastFile = null;
		this.render();
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// PLUGIN
// ─────────────────────────────────────────────────────────────────────────────

class SidebarEmphasisPlugin extends Plugin {
	async onload() {
		this.styleEl = null;
		this.injectStyles();

		this.registerView(VIEW_TYPE, (leaf) => new SidebarEmphasisView(leaf, this));

		this.addCommand({
			id: 'show-emphasis-panel',
			name: 'Show emphasis cloud',
			callback: () => this.activateView()
		});

		this.addRibbonIcon('italic', 'Show emphasis cloud', () => this.activateView());

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (leaf?.view?.getViewType?.() === 'markdown') {
					this._refreshView();
				}
			})
		);

		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				const active = this.app.workspace.getActiveFile();
				if (active && file.path === active.path) {
					clearTimeout(this._modifyTimer);
					this._modifyTimer = setTimeout(() => this._forceRefresh(), 1000);
				}
			})
		);
	}

	async activateView() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		if (existing.length > 0) {
			this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		await leaf.setViewState({ type: VIEW_TYPE, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	_refreshView() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof SidebarEmphasisView) leaf.view.render();
		}
	}

	_forceRefresh() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof SidebarEmphasisView) leaf.view.forceRender();
		}
	}

	injectStyles() {
		if (document.getElementById('sidebar-emphasis-styles')) return;
		this.styleEl = document.createElement('style');
		this.styleEl.id = 'sidebar-emphasis-styles';
		this.styleEl.textContent = STYLES;
		document.head.appendChild(this.styleEl);
	}

	onunload() {
		if (this.styleEl) { this.styleEl.remove(); this.styleEl = null; }
		clearTimeout(this._modifyTimer);
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// STYLES
// ─────────────────────────────────────────────────────────────────────────────

const STYLES = `
.sidebar-emphasis-view {
	padding: 8px;
}

.se-empty {
	color: var(--text-muted);
	font-style: italic;
	padding: 16px 8px;
	text-align: center;
}

.se-header {
	font-size: var(--font-ui-small);
	color: var(--text-muted);
	padding: 4px 8px 10px;
	border-bottom: 1px solid var(--background-modifier-border);
	margin-bottom: 8px;
}

.se-count {
	font-weight: 700;
	color: var(--text-normal);
}

.se-cloud {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	padding: 4px;
	align-items: center;
	justify-content: center;
}

.se-tag {
	display: inline-block;
	padding: 2px 8px;
	border-radius: var(--radius-m);
	background: var(--background-modifier-hover);
	font-style: italic;
	color: var(--text-normal);
	line-height: 1.4;
	cursor: pointer;
}

.se-tag:hover {
	background: var(--background-modifier-border);
}
`;

module.exports = SidebarEmphasisPlugin;
