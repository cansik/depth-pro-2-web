"""Convert photos to RGB-D archives with the upstream PyTorch model."""

from pathlib import Path

import click
from depth_pro_2 import PRESETS, create_model_and_transforms, load_rgb
from depth_pro_2.cli import (
    PRECISIONS,
    VIDEO_EXTENSIONS,
    collect_inputs,
    color_scale,
    grayscale16,
    inverse_metric_depth,
    write_npz,
)

from .rgbd import write_rgbd


@click.command()
@click.option(
    "-i",
    "inputs",
    type=click.Path(path_type=Path, exists=True),
    multiple=True,
    required=True,
    help="Photo or directory of photos. Repeat for more inputs.",
)
@click.option(
    "-o",
    "output",
    type=click.Path(path_type=Path, file_okay=False),
    default="out",
    show_default=True,
    help="Output directory.",
)
@click.option(
    "-m", "model", type=click.Choice(sorted(PRESETS)), default="depthpro2-s", show_default=True
)
@click.option("--precision", type=click.Choice(sorted(PRECISIONS)))
@click.option("--save-npz", is_flag=True, help="Also save float32 depth and focal length.")
@click.option("--save-png16", is_flag=True, help="Also save 16-bit inverse depth.")
def main(inputs, output, model, precision, save_npz, save_png16):
    """Create a .rgbd archive for each input photo."""
    paths = collect_inputs(inputs, output)
    if any(path.suffix.lower() in VIDEO_EXTENSIONS for path in paths):
        raise click.UsageError("RGB-D export requires photo inputs.")
    output.mkdir(parents=True, exist_ok=True)
    net, transform = create_model_and_transforms(model, precision=PRECISIONS.get(precision))
    for path in paths:
        image, focal = load_rgb(path)
        prediction = net.infer(transform(image), f_px=focal)
        destination = output / f"{path.stem}.rgbd"
        focal_px = float(prediction["focallength_px"])
        source = "exif" if focal is not None else "estimated"
        write_rgbd(
            destination,
            path,
            image,
            prediction["depth"].float().cpu().numpy(),
            focal_length_px=focal_px,
            focal_length_source=source,
            model=model,
        )
        if save_npz:
            write_npz(output / f"{path.stem}-depth.npz", prediction)
        if save_png16:
            inverse = inverse_metric_depth(prediction)
            grayscale16(inverse, color_scale(inverse)).save(output / f"{path.stem}-depth16.png")
        click.echo(f"Wrote {destination} (focal length {focal_px:.1f} px, {source}).")


if __name__ == "__main__":
    main()
