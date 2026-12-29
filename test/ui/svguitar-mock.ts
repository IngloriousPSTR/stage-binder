// svguitar picks its Node.js renderer under node:test, which cannot draw into
// happy-dom. This stand-in leaves one <svg> holding the shape it was given.
export class SVGuitarChord {
	private shape: unknown = null;

	constructor(private el: HTMLElement) {}

	configure(): this {
		return this;
	}

	chord(shape: unknown): this {
		this.shape = shape;
		return this;
	}

	draw(): void {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("data-shape", JSON.stringify(this.shape));
		this.el.append(svg);
	}
}
